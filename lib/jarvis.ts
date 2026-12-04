// lib/jarvis.ts — advisory observation and review layer for V29 SIMPLE EMA/Stoch strategy
import { Redis } from "./supabase-kv";

import { evaluateGates } from "./strategy";
import type { Candle, Signal } from "./strategy";

const redis = new Redis();
const JARVIS_KEY = "cxswitch:jarvis_state";

export type JarvisVerdict = "GOOD" | "WATCH" | "WARN" | "VETO";

export interface JarvisReview {
  verdict: JarvisVerdict;
  reason: string;
  skepticWarning?: string;
}

function devilAdvocateWarnings(direction: "LONG" | "SHORT", snapshot: any): string[] {
  const warnings: string[] = [];
  const macro = String(snapshot?.dailyDirection || "").toUpperCase();
  const slope = Number(snapshot?.dailyFastEma5Slope);
  const slopeUp = Number.isFinite(slope) ? slope > 0 : snapshot?.dailyFastEma5SlopeUp === true;
  const slopeDown = Number.isFinite(slope) ? slope < 0 : snapshot?.dailyFastEma5SlopeUp === false;

  if ((macro === "SHORT" || macro === "BEAR" || macro === "BEARISH") && slopeUp) {
    warnings.push("1D macro is SHORT, but fast EMA5/13 momentum is starting to slope UP — reversal risk.");
  } else if ((macro === "LONG" || macro === "BULL" || macro === "BULLISH") && slopeDown) {
    warnings.push("1D macro is LONG, but fast EMA5/13 momentum is starting to slope DOWN — reversal risk.");
  }

  const candles = Array.isArray(snapshot?.momentumCandles4h) ? snapshot.momentumCandles4h : [];
  const derivedStoch = candles.length ? stochState(candles.map((c:any) => Number(c.close))) : null;
  const k = Number(snapshot?.stochK4h ?? snapshot?.stochK ?? derivedStoch?.k);
  const pk = Number(snapshot?.stochK4hPrev ?? derivedStoch?.pk);
  const d = Number(snapshot?.stochD4h ?? derivedStoch?.d);
  const pd = Number(snapshot?.stochD4hPrev ?? derivedStoch?.pd);
  const recent = candles.slice(-5);
  if (recent.length >= 5) {
    const first = Number(recent[0]?.close);
    const last = Number(recent[recent.length - 1]?.close);
    if (first > 0 && last > 0) {
      const directionalRun = (last / first - 1) * 100 * (direction === "LONG" ? 1 : -1);
      if (directionalRun > 5 && ((direction === "LONG" && k > 95) || (direction === "SHORT" && k < 5))) {
        warnings.push(`4H Stoch is pinned at ${k.toFixed(1)} after a ${directionalRun.toFixed(1)}% run in the trade direction over five candles — exhaustion/fade risk.`);
      }
    }
  }

  const crossedUp = Number.isFinite(pk) && Number.isFinite(pd) && Number.isFinite(k) && Number.isFinite(d) && pk <= pd && k > d;
  const crossedDown = Number.isFinite(pk) && Number.isFinite(pd) && Number.isFinite(k) && Number.isFinite(d) && pk >= pd && k < d;
  if (direction === "SHORT" && crossedUp && pk < 20) {
    warnings.push(`4H Stoch is crossing UP from oversold (K ${pk.toFixed(1)} → ${k.toFixed(1)}) against the SHORT — counter-trend bounce risk.`);
  } else if (direction === "LONG" && crossedDown && pk > 80) {
    warnings.push(`4H Stoch is crossing DOWN from overbought (K ${pk.toFixed(1)} → ${k.toFixed(1)}) against the LONG — counter-trend pullback risk.`);
  }

  return warnings;
}

function formatSkepticWarning(warnings: string[]): string | undefined {
  return warnings.length ? "[JARVIS SKEPTIC] WARNING: " + warnings.join(" ") : undefined;
}

/**
 * Active-position advisory only. A favourable move with an aligned 1D macro
 * reframes the fast-EMA warning as profit protection, not thesis failure.
 * Other warnings remain Skeptic warnings. This never changes trade execution.
 */
function formatActivePositionWarning(
  warnings: string[],
  direction: "LONG" | "SHORT",
  favourableMovePct: number | null,
  dailyDirection: unknown,
): string | undefined {
  const macro = String(dailyDirection || "").toUpperCase();
  const macroAligned = direction === "SHORT"
    ? ["SHORT", "BEAR", "BEARISH"].includes(macro)
    : ["LONG", "BULL", "BULLISH"].includes(macro);
  const emaWarning = warnings.find(w => w.startsWith("1D macro is "));
  const otherWarnings = warnings.filter(w => !w.startsWith("1D macro is "));
  const canProtectProfit = !!emaWarning && macroAligned &&
    favourableMovePct !== null && Number.isFinite(favourableMovePct) && favourableMovePct > 0;

  const parts: string[] = [];
  if (canProtectProfit) {
    const momentum = direction === "SHORT" ? "UP" : "DOWN";
    const macroLabel = direction === "SHORT" ? "bearish" : "bullish";
    parts.push(
      "[JARVIS PROFIT PROTECTION] NOTE: The 1D " + macroLabel +
      " macro still supports the " + direction +
      ". Price is " + favourableMovePct!.toFixed(2) +
      "% in favour, but daily EMA5/13 momentum is turning " + momentum +
      " — watch for a countertrend " + (direction === "SHORT" ? "bounce" : "pullback") +
      ". This is not confirmation of a macro reversal."
    );
  } else if (emaWarning) {
    otherWarnings.unshift(emaWarning);
  }
  if (otherWarnings.length) parts.push("[JARVIS SKEPTIC] WARNING: " + otherWarnings.join(" "));
  return parts.length ? parts.join(" ") : undefined;
}

export interface JarvisOpportunity {
  direction: "LONG" | "SHORT";
  strength: "DEVELOPING" | "CONFIRMED";
  reason: string;
  activePosition?: "LONG" | "SHORT";
  positionConflict?: boolean;
}

export interface JarvisPairState {
  pair: string;
  direction: "LONG" | "SHORT" | "NEUTRAL";
  verdict: JarvisVerdict;
  reason: string;
  skepticWarning?: string;
  currentAnalysis: string;
  opportunity?: JarvisOpportunity;
  updatedAt: number;
  position?: { direction: "LONG" | "SHORT"; entry: number; stop: number; tp1?: number; tp2?: number };
}

export interface JarvisSnapshot {
  portfolioState: "GOOD" | "WATCH" | "WARN" | "VETO";
  whatChanged: string;
  pairs: Record<string, JarvisPairState>;
  updatedAt: number;
}

function directionFromDaily(value:any): "BULL" | "BEAR" | "NEUTRAL" {
  if(value === "BULL" || value === "LONG" || value === "BULLISH") return "BULL";
  if(value === "BEAR" || value === "SHORT" || value === "BEARISH") return "BEAR";
  return "NEUTRAL";
}

function directionFrom4H(snapshot:any): "BULL" | "BEAR" | "NEUTRAL" {
  // 4H EMA5/13 is trade-management context; it never gates a V29 SIMPLE entry.
  const tacticalDirection=String(snapshot?.fourHTacticalDirection||"").toUpperCase();
  if(tacticalDirection==="BULL"||tacticalDirection==="LONG")return "BULL";
  if(tacticalDirection==="BEAR"||tacticalDirection==="SHORT")return "BEAR";
  const tacticalLabel=String(snapshot?.fourH513?.label || snapshot?.fourH513?.stage || "");
  if(tacticalLabel.includes("BEARISH")) return "BEAR";
  if(tacticalLabel.includes("BULLISH")) return "BULL";
  if(snapshot?.fourHDirection === "BULL" || snapshot?.fourHDirection === "LONG" || snapshot?.fourHDirection === "BULLISH") return "BULL";
  if(snapshot?.fourHDirection === "BEAR" || snapshot?.fourHDirection === "SHORT" || snapshot?.fourHDirection === "BEARISH") return "BEAR";
  const e8=Number(snapshot?.ema8_4h), e21=Number(snapshot?.ema21_4h);
  if(Number.isFinite(e8)&&Number.isFinite(e21)) return e8>e21?"BULL":e8<e21?"BEAR":"NEUTRAL";
  return "NEUTRAL";
}

function reviewFiredSignalBase(signal: Signal, snapshot:any): JarvisReview {
  if(signal.signalClass==="REVERSAL" || signal.type==="REVERSAL_SHORT" || signal.type==="REVERSAL_LONG"){
    return { verdict:"WARN", reason:"counter-trend reversal — reduce size, tighter management" };
  }
  const oneD = directionFromDaily(snapshot?.dailyDirection);
  const dailyStrength = String(snapshot?.dailyStrength || "NEUTRAL");
  if(oneD === "BULL" && signal.direction === "SHORT" && dailyStrength === "HIGH") {
    return { verdict:"WARN", reason:"SHORT against HIGH-strength BULL 1D context" };
  }
  if(oneD === "BEAR" && signal.direction === "LONG" && dailyStrength === "HIGH") {
    return { verdict:"WARN", reason:"LONG against HIGH-strength BEAR 1D context" };
  }

  const fourH = directionFrom4H(snapshot);
  if(signal.direction === "LONG" && fourH === "BEAR") {
    return { verdict:"WARN", reason:"LONG with 4H BEAR" };
  }
  if(signal.direction === "SHORT" && fourH === "BULL") {
    return { verdict:"WARN", reason:"SHORT with 4H BULL" };
  }

  const k = Number(snapshot?.stochK);
  if(signal.direction === "LONG" && Number.isFinite(k) && k >= 90) {
    return { verdict:"WARN", reason:`LONG with Stoch K ${k} already extended` };
  }
  if(signal.direction === "SHORT" && Number.isFinite(k) && k <= 10) {
    return { verdict:"WARN", reason:`SHORT with Stoch K ${k} already extended` };
  }

  return { verdict:"GOOD", reason:"Aligned with 1D and 4H context" };
}


export function reviewFiredSignal(signal: Signal, snapshot:any): JarvisReview {
  const base = reviewFiredSignalBase(signal, snapshot);
  const skepticWarning = formatSkepticWarning(devilAdvocateWarnings(signal.direction, snapshot));
  return skepticWarning
    ? { verdict: "WARN", reason: base.verdict === "WARN" ? base.reason + " · " + skepticWarning : skepticWarning, skepticWarning }
    : base;
}

function detectOpportunity(m:any, evaluation:any): JarvisOpportunity|undefined {
  const tactical=directionFrom4H(m);
  const tacticalDirection=tactical==="BULL"?"LONG":tactical==="BEAR"?"SHORT":null;
  if(!tacticalDirection)return undefined;

  const k1=Number(m?.stochK1d),d1=Number(m?.stochD1d),pk1=Number(m?.stochK1dPrev),pd1=Number(m?.stochD1dPrev);
  const k4=Number(m?.stochK4h),d4=Number(m?.stochD4h),pk4=Number(m?.stochK4hPrev),pd4=Number(m?.stochD4hPrev);
  if(![k1,d1,k4,d4].every(Number.isFinite))return undefined;

  // Opportunity recognition is deliberately separate from the trade gates.
  // The 4H tactical direction is the anchor: a Stoch move against it is
  // context/noise, not an opportunity. This prevents false alerts such as
  // "BULL opportunity" while 4H tactical direction is BULL but Stoch is bearish.
  const fourHTurn=tacticalDirection==="LONG"
    ? (Number.isFinite(pk4)&&Number.isFinite(pd4)&&pk4<=pd4&&k4>d4) || k4>d4
    : (Number.isFinite(pk4)&&Number.isFinite(pd4)&&pk4>=pd4&&k4<d4) || k4<d4;

  if(!fourHTurn)return undefined;

  const dailyTurn=tacticalDirection==="LONG"
    ? (Number.isFinite(pk1)&&Number.isFinite(pd1)&&pk1<=pd1&&k1>d1) || k1>d1
    : (Number.isFinite(pk1)&&Number.isFinite(pd1)&&pk1>=pd1&&k1<d1) || k1<d1;

  const both=dailyTurn;
  const dirText=tacticalDirection==="LONG"?"bullish":"bearish";

  return {
    direction:tacticalDirection,
    strength:both?"CONFIRMED":"DEVELOPING",
    reason:both
      ? `The 1D and 4H Stoch are turning ${dirText} together. Momentum is lining up.`
      : `The 4H is leaning ${dirText} and its Stoch agrees. The 1D has not joined it yet — watch, don’t chase.`
  };
}

/** Advisory-only radar for V29 SIMPLE. It observes the exact EMA/Stoch setup and never gates execution. */
export function buildJarvisNarrative(marketSnapshot:any[], activeSignals:any[]):Record<string,string> {
  const activeByPair=new Map((activeSignals||[]).map(x=>[String(x?.pair||""),x]));
  const narratives:Record<string,string>={};
  for(const m of marketSnapshot||[]){
    const pair=String(m?.pair||"?"),active=activeByPair.get(pair);
    const direction=String(m?.dailyDirection||"NEUTRAL").toUpperCase();
    const k=Number(m?.stochK4h??m?.stochK);
    if(active){
      const price=Number(m?.currentPrice??m?.price),entry=Number(active.entry);
      const pnl=Number.isFinite(price)&&Number.isFinite(entry)&&entry>0?((price-entry)/entry*100)*(active.direction==="SHORT"?-1:1):null;
      narratives[pair]="ACTIVE "+String(active.direction||"").toUpperCase()+" · "+(pnl===null?"PnL unavailable":(pnl>=0?"+":"")+pnl.toFixed(2)+"% PnL")+". V29 SIMPLE management is price-only: fixed 2× ATR stop and 5× ATR target.";
      continue;
    }
    if(direction!=="LONG"&&direction!=="SHORT"){
      narratives[pair]="Waiting for a completed daily EMA8/21 direction.";
    }else if(!Number.isFinite(k)){
      narratives[pair]="Daily "+direction+" bias is set; closed 4H Stoch RSI is unavailable.";
    }else if(direction==="LONG"?k<20:k>80){
      narratives[pair]="READY: "+pair+" "+direction+" · completed daily EMA8/21 direction and 4H Stoch K "+k.toFixed(1)+" is at the directional extreme. Entry uses the next 4H open.";
    }else{
      narratives[pair]="Watching "+pair+" "+direction+" · 4H Stoch K "+k.toFixed(1)+"; waiting for K "+(direction==="LONG"?"below 20":"above 80")+".";
    }
  }
  return narratives;
}
function pairState(m:any, active:any): JarvisPairState {
  const candles=Array.isArray(m?.momentumCandles4h)?m.momentumCandles4h:[];
  const evaluation=candles.length?evaluateGates(String(m?.pair||"?"),candles,Number(m?.currentPrice??m?.price??0)):null;
  let opportunity=detectOpportunity(m,evaluation);
  if(opportunity && (active?.direction==="LONG" || active?.direction==="SHORT")){
    const activeDirection=active.direction as "LONG"|"SHORT";
    opportunity={...opportunity,activePosition:activeDirection,positionConflict:activeDirection!==opportunity.direction};
  }
  const dailyDirection=directionFromDaily(m?.dailyDirection);
  const direction=(active?.direction || (dailyDirection==="BULL"?"LONG":dailyDirection==="BEAR"?"SHORT":m?.dailyLive?.direction || m?.direction) || "NEUTRAL") as "LONG"|"SHORT"|"NEUTRAL";
  let review: JarvisReview = active
    ? reviewFiredSignal({
        id:String(active.id||"active"),
        pair:String(active.pair||m?.pair||"?"),
        direction:active.direction,
        type:active.type==="REVERSAL_SHORT"?"REVERSAL_SHORT":active.type==="REVERSAL_LONG"?"REVERSAL_LONG":active.type==="ENTRY_2"?"ENTRY_2":"ENTRY_1",
        signalClass:active.signalClass==="REVERSAL"?"REVERSAL":"TREND",
        sizeMultiplier:active.sizeMultiplier===0.5?0.5:1,
        entry:Number(active.entry||0),
        stop:Number(active.stop||0),
        tp1:Number(active.tp1||0),
        tp2:Number(active.tp2||active.target||0),
        rr:Number(active.rr||0),
        adx:Number(active.adx||0),
        rsi:Number(active.rsi||0),
        stochK:Number(active.stochK||m?.stochK||0),
        stochD:Number(active.stochD||m?.stochD||0),
        expectedMove:5,
        reason:String(active.reason||""),
        timestamp:Number(active.timestamp||Date.now()),
        version:Number(active.version||0),
      }, m)
    : {
        verdict:"WATCH",
        reason:!evaluation
          ? "No active position · market context unavailable; waiting for a valid V29 snapshot."
          : !dailyDirection || dailyDirection==="NEUTRAL"
            ? "No active position · waiting for completed daily EMA8/21 direction."
            : !Number.isFinite(Number(m?.stochK4h??m?.stochK))
              ? "No active position · daily "+(dailyDirection==="BEAR"?"SHORT":"LONG")+" bias set; 4H Stoch RSI unavailable."
              : (dailyDirection==="BEAR" ? Number(m?.stochK4h??m?.stochK)<=80 : Number(m?.stochK4h??m?.stochK)>=20)
                ? "No active position · daily "+(dailyDirection==="BEAR"?"SHORT":"LONG")+" bias; 4H Stoch K "+Number(m?.stochK4h??m?.stochK).toFixed(1)+" has not reached the V29 entry extreme."
                : "No active position · V29 entry conditions appear ready; awaiting confirmed cron signal."
      };

  const price=Number(m?.currentPrice??m?.price), entry=Number(active?.entry);
  const move=Number.isFinite(price)&&Number.isFinite(entry)&&entry!==0
    ? ((price-entry)/entry*100)*(active?.direction==="SHORT"?-1:1)
    : null;
  if (active) {
    const activeWarning = formatActivePositionWarning(
      devilAdvocateWarnings(active.direction, m),
      active.direction,
      move,
      m?.dailyDirection,
    );
    if (activeWarning) {
      review = {
        ...review,
        verdict: activeWarning.includes("[JARVIS SKEPTIC]") ? "WARN" : "GOOD",
        reason: activeWarning,
        skepticWarning: activeWarning.includes("[JARVIS SKEPTIC]") ? activeWarning : undefined,
      };
    }
  }
  const currentAnalysis=active && move!==null
    ? `${move>=0?"Up":"Down"} ${Math.abs(move).toFixed(1)}% from entry · ${review.reason}`
    : review.reason;

  return {
    pair:String(m?.pair||active?.pair||"?"),
    direction,
    verdict:review.verdict,
    reason:review.reason,
    skepticWarning:review.skepticWarning,
    currentAnalysis,
    opportunity,
    updatedAt:Date.now(),
    position:active?{direction:active.direction,entry:Number(active.entry),stop:Number(active.stop),tp1:active.tp1,tp2:active.tp2}:undefined,
  };
}

export async function getJarvisSnapshot(): Promise<JarvisSnapshot|null> {
  return await redis.get<JarvisSnapshot>(JARVIS_KEY);
}

export async function runJarvis(marketData:any[], active:any[]): Promise<JarvisSnapshot> {
  const activeByPair=new Map(active.map(x=>[x.pair,x]));
  const pairs:Record<string,JarvisPairState>={};
  for(const m of marketData) pairs[m.pair]=pairState(m,activeByPair.get(m.pair));
  const narratives=buildJarvisNarrative(marketData,active);
  for(const [pair,narrative] of Object.entries(narratives)){if(pairs[pair]){pairs[pair].currentAnalysis=narrative;pairs[pair].reason=activeByPair.has(pair)?"Active position · advisory momentum review":"Pre-signal radar · monitoring V29 SIMPLE EMA/Stoch conditions";}}
  const all=Object.values(pairs);
  const hasVeto=all.some(x=>x.verdict==="VETO");
  const hasWarn=all.some(x=>x.verdict==="WARN");
  const hasWatch=all.some(x=>x.verdict==="WATCH");
  const watched=all.filter(x=>!x.position).length;
  const closest=marketData.filter(m=>!activeByPair.has(m.pair)&&["LONG","SHORT"].includes(String(m.dailyDirection))&&Number.isFinite(Number(m.stochK4h??m.stochK))).map(m=>({m,distance:Math.abs(Number(m.stochK4h??m.stochK)-(m.dailyDirection==="LONG"?20:80))})).sort((a,b)=>a.distance-b.distance)[0];
  const closestText=closest?" Closest trigger: "+closest.m.pair+" "+closest.m.dailyDirection+" · Stoch K "+Number(closest.m.stochK4h??closest.m.stochK).toFixed(1)+".":"";
  const snapshot:JarvisSnapshot={
    portfolioState:hasVeto?"VETO":hasWarn?"WARN":hasWatch?"WATCH":"GOOD",
    whatChanged:"Watching "+watched+" setups."+closestText,
    pairs,
    updatedAt:Date.now(),
  };
  await redis.set(JARVIS_KEY,snapshot);
  return snapshot;
}

function roundState(n:number,d=1){const m=10**d;return Math.round(n*m)/m}
function emaState(a:number[],p:number){if(!a.length)return[];const k=2/(p+1),o=[a[0]];for(let i=1;i<a.length;i++)o.push(a[i]*k+o[i-1]*(1-k));return o}
function atrState(c:Candle[],p=14){if(c.length<2)return 0;const v:number[]=[];for(let i=Math.max(1,c.length-p);i<c.length;i++){const x=c[i],q=c[i-1];v.push(Math.max(x.high-x.low,Math.abs(x.high-q.close),Math.abs(x.low-q.close)))}return v.reduce((a,b)=>a+b,0)/v.length}
function dailyState(c:Candle[]){const m=new Map<string,Candle[]>();for(const x of [...c].sort((a,b)=>a.timestamp-b.timestamp)){const k=new Date(x.timestamp).toISOString().slice(0,10),b=m.get(k)??[];b.push(x);m.set(k,b)}return[...m.values()].map(b=>({timestamp:b[0].timestamp,open:b[0].open,high:Math.max(...b.map(x=>x.high)),low:Math.min(...b.map(x=>x.low)),close:b.at(-1)!.close,volume:b.reduce((s,x)=>s+x.volume,0)}))}
function swingsState(c:Candle[],high:boolean){const o:{index:number;price:number}[]=[];for(let i=2;i<c.length-2;i++){const p=high?c[i].high:c[i].low;let ok=true;for(let j=1;j<=2;j++)if(high?(p<=c[i-j].high||p<=c[i+j].high):(p>=c[i-j].low||p>=c[i+j].low))ok=false;if(ok)o.push({index:i,price:p})}return o}
function zoneState(c:Candle[],dir:"LONG"|"SHORT",p:number,a:number,e21:number){if(!a)return null;const z:{type:string;price:number;distance:number}[]=[];const sw=swingsState(c,dir==="SHORT"),n=sw.length;if(n>=2){const pts=sw.slice(-5),sx=pts.reduce((s,x)=>s+x.index,0),sy=pts.reduce((s,x)=>s+x.price,0),sxy=pts.reduce((s,x)=>s+x.index*x.price,0),sx2=pts.reduce((s,x)=>s+x.index*x.index,0),den=pts.length*sx2-sx*sx;if(den){const slope=(pts.length*sxy-sx*sy)/pts.length,intercept=(sy-slope*sx)/pts.length,lp=slope*(c.length-1)+intercept;if((dir==="LONG"&&slope>0)||(dir==="SHORT"&&slope<0))z.push({type:"trendline",price:lp,distance:Math.abs(p-lp)})}}z.push({type:"EMA21",price:e21,distance:Math.abs(p-e21)});const s=sw.at(-1);if(s)z.push({type:dir==="LONG"?"swing low":"swing high",price:s.price,distance:Math.abs(p-s.price)});z.sort((x,y)=>x.distance-y.distance);return z[0]??null}
function stochState(a:number[]){const rs:number[]=[];if(a.length<=14)return{k:50,d:50,pk:50,pd:50};let g=0,l=0;for(let i=1;i<=14;i++){const x=a[i]-a[i-1];if(x>=0)g+=x;else l-=x}let ag=g/14,al=l/14;rs.push(al===0?100:100-100/(1+ag/al));for(let i=15;i<a.length;i++){const x=a[i]-a[i-1];ag=(ag*13+Math.max(x,0))/14;al=(al*13+Math.max(-x,0))/14;rs.push(al===0?100:100-100/(1+ag/al))}const raw:number[]=[];for(let i=13;i<rs.length;i++){const w=rs.slice(i-13,i+1),lo=Math.min(...w),hi=Math.max(...w);raw.push(hi===lo?50:(rs[i]-lo)/(hi-lo)*100)}const k:number[]=[],d:number[]=[];for(let i=2;i<raw.length;i++)k.push(raw.slice(i-2,i+1).reduce((x,y)=>x+y,0)/3);for(let i=2;i<k.length;i++)d.push(k.slice(i-2,i+1).reduce((x,y)=>x+y,0)/3);return{k:k.at(-1)??50,d:d.at(-1)??50,pk:k.at(-2)??50,pd:d.at(-2)??50}}

export function narratePairState(pair:string,market:any,candles4h:Candle[],signal:Signal|undefined,candles15m:Candle[]=[]):string{
  void candles15m;
  const c=[...candles4h].sort((a,b)=>a.timestamp-b.timestamp);
  if(!c.length)return "[JARVIS STATE] "+pair+" — Status unavailable.";
  const p=Number(market?.currentPrice??market?.price??c.at(-1)?.close??0);
  const evaluation=evaluateGates(pair,c,p);
  const daily=String(market?.dailyDirection??evaluation.direction??"NEUTRAL").toUpperCase();
  const k=Number(market?.stochK4h??market?.stochK);
  const skepticWarning=signal?formatSkepticWarning(devilAdvocateWarnings(signal.direction,market)):undefined;
  if(signal)return "[JARVIS STATE] "+pair+" — V29 SIMPLE "+signal.direction+" entry fired. Completed daily EMA8/21 and closed 4H Stoch RSI extreme confirmed. Single target "+signal.tp2.toFixed(2)+"."+(skepticWarning?" "+skepticWarning:"");
  if(daily!=="LONG"&&daily!=="SHORT")return "[JARVIS STATE] "+pair+" — Waiting for a completed daily EMA8/21 direction.";
  if(!Number.isFinite(k))return "[JARVIS STATE] "+pair+" — Daily "+daily+" direction is set; 4H Stoch RSI unavailable.";
  const extreme=daily==="LONG"?k<20:k>80;
  return "[JARVIS STATE] "+pair+" — Daily "+daily+" direction. 4H Stoch K "+k.toFixed(1)+". "+(extreme?"Directional extreme reached; waiting for dispatch.":"Waiting for K "+(daily==="LONG"?"below 20":"above 80")+".");
}
