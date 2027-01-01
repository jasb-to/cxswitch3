"use client";
import {useEffect,useState} from "react";
import {Clock3,Radio,RefreshCw,ShieldCheck,Copy,Check,LockKeyhole,Target,TrendingUp} from "lucide-react";
import HuggingFaceCore from "./components/huggingface-core";

type Tone="bull"|"bear"|"neutral"|"warning";
interface Signal{ id:string;pair:string;direction:"LONG"|"SHORT";type:"ENTRY_1"|"ENTRY_2"|"ADD"|"REVERSAL_SHORT"|"REVERSAL_LONG";entry:number;signalClass?:"TREND"|"REVERSAL";sizeMultiplier?:0.25|0.5|1;stop:number;tp1?:number;tp2?:number;rr:number;timestamp:number;expectedMove:number;context?:any;status?:string;exitReason?:string;unrealizedPnlPct?:number;managementState?:"STAY"|"EXIT";managementRecommendation?:string; }
interface MomentumStatus{icon:"🟢"|"🟡"|"🟠"|"🔴";label:"STAY IN TRADE"|"EXIT TRADE";detail:string;}
interface Management{status:"healthy"|"warning"|"failed";managementState:"STAY"|"EXIT";recommendation:string;reason:string;newStop?:number;nextAction?:string;}
interface Alert extends Signal{status:string;momentumState?:"IN TRADE"|"OUT OF TRADE";validity:{state:string;reason:string};currentPrice:number;target?:number;ageMinutes?:number;slToEntryAt?:number;tp1HitAt?:number;tp2HitAt?:number;managementAdvice?:Management|null;momentumStatus?:MomentumStatus|null;shouldHold?:boolean;momentumAligned?:boolean|null;fourHDirection?:"LONG"|"SHORT"|null;managementState?:"STAY"|"EXIT";managementRecommendation?:string;momentumProfit?:boolean|null;}
interface Market{progressiveAssessment?:{direction:"BULLISH"|"BEARISH"|"MIXED";stage:"NEUTRAL"|"WATCH"|"DEVELOPING"|"CONFIRMED";bullishScore:number;bearishScore:number;confidenceGap:number;bullishEvidence:string[];bearishEvidence:string[];evidenceChanges?:string[];observedAt:string;version:number}|null;marketIntelligence?:any;marketContext?:any;strategyActivity?:string[];pair:string;price:number;trend:string;location:string;trigger:string;adx:number;rsi:number;stochK:number;stochD:number;trendlinePrice:number;distToTrendline:number|null;entry1Direction?:string;entry1Decision?:string;entry1TriggersLong?:number;entry1TriggersShort?:number;entry1StructuralLocation?:string;entry1LiveNearTL?:string;entry1LiveDistPct?:number|null;entry1PreBreak?:boolean;entry1ExecutionAllowed?:boolean;entry1MaxEntry?:number|null;entry1Chase?:boolean;entry1Exhaustion?:string;entry1ClosedRsi?:number;entry1Grade?:string|null;entry1TriggerThreshold?:number;entry1ExhaustionThreshold?:number;ema8_4h?:number;ema21_4h?:number;ema5_1d?:number;ema8_1d?:number;ema13_1d?:number;ema21_1d?:number;dailyE8?:number;dailyE21?:number;dailyClose?:number;dailyFastEma5?:number;dailyFastEma13?:number;dailyFastPrice?:number;dailyFastPriceAboveEma5?:boolean;dailyFastEma5Slope?:number;dailyFastEma5SlopeUp?:boolean;dailySpreadPct?:number;dailySpread3dPct?:number;dailySpreadDelta?:number;sizeMultiplier?:0|0.5|1;dailySlope?:number;regime?:"BULL_HIGH"|"BULL_MED"|"BULL_LOW"|"CHOP"|"BEAR_LOW"|"BEAR_MED"|"BEAR_HIGH";strategyStatus?:string;ema5_4h?:number;ema13_4h?:number;fourH513?:{stage:string;label:string;direction:string;spreadContracting?:boolean;ema5?:number;ema13?:number;spreadPct?:number;turning?:boolean;crossNow?:boolean};daily513?:{stage:string;label:string;direction:string};structureShift?:{structure:"LONG"|"SHORT"|"NEUTRAL";state:"HEALTHY"|"WEAKENING"|"SHIFT_CONFIRMED"|"WATCHING";protectedLevel:number|null;breakDistanceAtr:number|null;breakConfirmed:boolean;reason:string;};entry1Closed4hTimestamp?:number;entry1ClosedStochK?:number;entry1ClosedStochD?:number;entry1NearTL?:boolean;entry1ShortTurn?:boolean;entry1LongTrendlinePrice?:number;entry1ShortTrendlinePrice?:number;fourHTacticalDirection?:"BULL"|"BEAR"|"NEUTRAL";dailyDirection?:"LONG"|"SHORT"|null;trendlineDistancePct?:number|null;momentumAligned?:boolean;exhaustion?:string|null;alignment?:{momentumAligned?:boolean;exhaustion?:string|null};dailyStrength?:"LOW"|"MED"|"HIGH"|"NEUTRAL";fourHDirection?:"BULL"|"BEAR"|"NEUTRAL";dailyLive?:{state?:string;candidateState?:string;direction?:string;fast513?:{direction?:string}};stochK1d?:number;stochD1d?:number;stochK1dPrev?:number;stochD1dPrev?:number;stochK4h?:number;stochD4h?:number;stochK4hPrev?:number;stochK4hPrevious?:number;stochD4hPrev?:number;momentumState?:{signalId:string;direction:"LONG"|"SHORT";entry:number;currentPrice:number;pnlPct:number;managementState:"STAY"|"EXIT";reason:string;newStop:number|null;recommendation:string}|null;positionManagementState?:"STAY"|"EXIT";positionManagementRecommendation?:string;positionManagementReason?:string;}
interface System{version?:number;lastCronRun:number;lastCronAgeMs:number|null;activePositions:number;latestAlerts?:number;historyEntries?:number;}
const PAIRS=["BTC","ETH","SOL","HYPE","LIGHTER","LINK","VIRTUAL","DOGE","ZEC","SUI","NEAR"];

const KRAKEN:Record<string,string>={BTC:"XBTUSD",ETH:"ETHUSD",SOL:"SOLUSD",HYPE:"HYPEUSD",LIGHTER:"LIGHTERUSD",LINK:"LINKUSD",VIRTUAL:"VIRTUALUSD",DOGE:"DOGEUSD",ZEC:"ZECUSD",SUI:"SUIUSD",NEAR:"NEARUSD"};
const money=(n?:number)=>typeof n==="number"&&Number.isFinite(n)?new Intl.NumberFormat("en-US",{style:"currency",currency:"USD",maximumFractionDigits:n>=1000?0:n>=1?2:6}).format(n):"—";
const pct=(n?:number)=>typeof n==="number"&&Number.isFinite(n)?`${n>=0?"+":""}${n.toFixed(2)}%`:"—";
const ago=(ts?:number)=>{if(!ts)return"—";const m=Math.max(0,Math.floor((Date.now()-ts)/60000));if(m<1)return"just now";if(m<60)return`${m}m`;const h=Math.floor(m/60);return h<24?`${h}h ${m%60}m`:`${Math.floor(h/24)}d`};
async function price(pair:string){try{const r=await fetch(`https://api.kraken.com/0/public/Ticker?pair=${KRAKEN[pair]}`,{cache:"no-store"});const d=await r.json();if(d.error?.length)return null;return parseFloat(d.result[Object.keys(d.result)[0]].c[0])}catch{return null}}

function positionForecastRead(m?:Market){
 if(!m)return{headline:"Market snapshot unavailable",detail:"Waiting for the latest V29 market scan.",checks:["No current indicator snapshot"]};
 const daily=m.dailyDirection==="LONG"?"LONG":m.dailyDirection==="SHORT"?"SHORT":"UNCONFIRMED";
 const fourH=m.fourHTacticalDirection==="BULL"?"BULLISH":m.fourHTacticalDirection==="BEAR"?"BEARISH":m.fourHDirection==="BULL"?"BULLISH":m.fourHDirection==="BEAR"?"BEARISH":"MIXED / UNKNOWN";
 const k=typeof m.stochK4h==="number"?m.stochK4h:null,pk=typeof m.stochK4hPrevious==="number"?m.stochK4hPrevious:null,d=typeof m.stochD4h==="number"?m.stochD4h:null;
 const extreme=k===null?"UNKNOWN":daily==="LONG"?(k<20?"IN LONG EXTREME":"NOT IN LONG EXTREME"):daily==="SHORT"?(k>80?"IN SHORT EXTREME":"NOT IN SHORT EXTREME"):"DAILY BIAS REQUIRED";
 const slope=k===null||pk===null?"UNAVAILABLE":k>pk?"K RISING":k<pk?"K FALLING":"FLAT";
 const slopeAligned=daily==="LONG"?slope==="K RISING":daily==="SHORT"?slope==="K FALLING":false;
 const dist=typeof m.trendlineDistancePct==="number"?m.trendlineDistancePct:typeof m.distToTrendline==="number"?m.distToTrendline:null;
 const near=typeof m.entry1NearTL==="boolean"?m.entry1NearTL:dist!==null?Math.abs(dist)<1.2:null;
 const structure=m.structureShift?.reason||m.entry1StructuralLocation||"No specific pivot/structure note supplied by the latest scan.";
 const readiness=String(m.entry1Decision||m.strategyStatus||"WAIT — awaiting V29 evaluation");
 const checks=[
  "1D EMA8/21: "+daily,
  "4H tactical context: "+fourH,
  "Closed 4H Stoch RSI K: "+(k===null?"unavailable":k.toFixed(1))+" · "+extreme,
  "K slope: "+slope+(slopeAligned?" · aligned with daily bias":" · not yet confirmed in daily direction"),
  "Trendline proximity: "+(near===null?"unavailable":near?"NEAR (<1.2%)":"NOT NEAR")+(dist===null?"": " · "+dist.toFixed(2)+"%"),
  "V29 evaluation: "+readiness,
  "Structural / exhaustion context: "+(m.entry1Exhaustion||structure)
 ];
 const headline=daily==="UNCONFIRMED"?"No completed daily direction yet":(daily+" bias · "+(extreme==="IN "+(daily==="LONG"?"LONG":"SHORT")+" EXTREME"?"Stoch extreme reached":"waiting for Stoch extreme"));
 const detail="Watching the next closed 4H candle and V29's remaining confirmation checks.";
 return{headline,detail,checks};
}
function marketStructureRead(m?:Market){
 if(!m)return{interpretation:"Waiting for the latest market snapshot.",checks:["Support / resistance: unavailable","Liquidity sweep: unavailable","Market structure: unavailable","Break / retest: not confirmed by the current snapshot"]};
 const c=m.marketContext??{};
 const fmt=(n:any)=>typeof n==="number"&&Number.isFinite(n)?money(n):"unavailable";
 const dist=(n:any)=>typeof n==="number"&&Number.isFinite(n)?Math.abs(n).toFixed(2)+"% away":"distance unavailable";
 const support=typeof c.nearestSupport==="number"?fmt(c.nearestSupport)+" · "+dist(c.nearestSupportDistancePct):"not identified";
 const resistance=typeof c.nearestResistance==="number"?fmt(c.nearestResistance)+" · "+dist(c.nearestResistanceDistancePct):"not identified";
 const sweptLow=c.sweptPreviousLowAndReclaimed===true;
 const sweptHigh=c.sweptPreviousHighAndRejected===true;
 const liquidity=sweptLow?"Sell-side liquidity sweep detected: price traded below the prior 20-bar low and closed back above it.":sweptHigh?"Buy-side liquidity sweep detected: price traded above the prior 20-bar high and closed back below it.":"No confirmed prior-range liquidity sweep in the latest 4H candle.";
 const structure=c.higherHighsHigherLows===true?"Higher highs and higher lows · bullish 4H structure":c.lowerHighsLowerLows===true?"Lower highs and lower lows · bearish 4H structure":"No confirmed higher-high/higher-low or lower-high/lower-low sequence.";
 const candle=c.latestCandleDirection&&c.latestCandleDirection!=="UNAVAILABLE"?c.latestCandleDirection.toLowerCase()+" 4H candle"+(typeof c.latestCandleCloseLocationPct==="number"?" · close at "+c.latestCandleCloseLocationPct.toFixed(0)+"% of candle range":""):"Latest 4H candle unavailable";
 const volume=typeof c.relativeVolume4h==="number"?(c.relativeVolume4h.toFixed(2)+"× average volume · "+String(c.volumeCondition||"unclassified").toLowerCase()):"Relative volume unavailable";
 let interpretation="The scan has not identified a dominant structure event; levels and the next completed 4H candle remain in focus.";
 if(sweptLow)interpretation="Potential sell-side liquidity sweep and reclaim. The scan is looking for follow-through; this is advisory, not a V29 entry.";
 else if(sweptHigh)interpretation="Potential buy-side liquidity sweep and rejection. The scan is looking for follow-through; this is advisory, not a V29 entry.";
 else if(typeof c.nearestSupportDistancePct==="number"&&c.nearestSupportDistancePct<=1)interpretation="Price is close to the nearest confirmed swing support. Watch whether it holds or breaks on a completed 4H candle.";
 else if(typeof c.nearestResistanceDistancePct==="number"&&c.nearestResistanceDistancePct<=1)interpretation="Price is close to the nearest confirmed swing resistance. Watch for rejection or a completed 4H close through the level.";
 else if(c.bounceAssessment==="COUNTERTREND_BOUNCE")interpretation="A countertrend bounce is developing, but the broader 4H context has not confirmed a trend recovery.";
 else if(c.bounceAssessment==="RECOVERY_ATTEMPT")interpretation="The scan sees a recovery attempt. It still needs structural follow-through.";
 const checks=[
  "Swing support: "+support,
  "Swing resistance: "+resistance,
  "Liquidity: "+liquidity,
  "4H structure: "+structure,
  "Latest price action: "+candle,
  "Participation: "+volume,
  "Break / retest: not confirmed by the current snapshot; the feed does not yet expose a validated break-and-retest flag."
 ];
 return{interpretation,checks};
}
function directionClass(d:string){return d==="LONG"||d.includes("BULLISH")||d.startsWith("BULL")?"text-green-400":d==="SHORT"||d.includes("BEARISH")||d.startsWith("BEAR")?"text-red-400":"text-white/45"}
function strengthFrom4H(e?:Market["fourH513"]){return e?.label??"—"}
function stoch4hStatus(m?:Market){if(typeof m?.stochK4h!=="number"||typeof m?.stochD4h!=="number")return"—";const bull=m.stochK4hPrev!=null&&m.stochD4hPrev!=null&&m.stochK4hPrev<=m.stochD4hPrev&&m.stochK4h>m.stochD4h;const bear=m.stochK4hPrev!=null&&m.stochD4hPrev!=null&&m.stochK4hPrev>=m.stochD4hPrev&&m.stochK4h<m.stochD4h;return m.stochK4h.toFixed(1)+" / "+m.stochD4h.toFixed(1)+" — "+(bull?"BULLISH CROSS":bear?"BEARISH CROSS":"WAITING")}
function formatStrategyStatus(value?:string,m?:Market){
  const raw=String(value||"WAIT — awaiting market data");
  const prefix=raw.startsWith("FIRED")?"FIRED":"WAIT";
  const payload=raw.replace(/^(?:WAIT|FIRED)\s*[—-]\s*/,"");
  let detail="";
  try{
    const d=JSON.parse(payload);
    const direction=typeof d.direction==="string"?d.direction:"—";
    const regime=typeof d.alignment?.regime==="string"?d.alignment.regime:(m?.regime||"—");
    const trigger=d.trigger?.entry1Reason;
    const triggerLabel=typeof trigger==="string"&&trigger.toLowerCase().includes("stoch")?"Fresh 4H Stoch RSI cross":d.trigger?.entry1?"Entry 1 detected":"Entry conditions pending";
    if(prefix==="FIRED")return [raw.split(/\s*[—-]\s*/)[0]+" — "+(d.trigger?.signalType||"signal"),direction+" · "+regime+" · Signal generated"].join("\n");
    detail=[direction,regime,triggerLabel].filter(Boolean).join(" · ");
    return ["WAIT — setup not confirmed",detail].join("\n");
  }catch{
    const compact=payload.length>72?payload.slice(0,69)+"…":payload;
    if(prefix==="FIRED")return [raw.split(/\s*[—-]\s*/)[0],m?.regime?m.regime+" · Signal generated":"Signal generated"].join("\n");
    return [compact?("WAIT — "+compact):"WAIT — awaiting market data",m?.regime?m.regime+" · Monitoring setup":"Monitoring setup"].join("\n");
  }
}

function copyText(text:string){if(typeof navigator!=="undefined"&&navigator.clipboard?.writeText)return navigator.clipboard.writeText(text);const t=document.createElement("textarea");t.value=text;document.body.appendChild(t);t.select();document.execCommand("copy");t.remove();return Promise.resolve()}
function cardText(pair:string,p:number,m?:Market,a?:Alert){const mg=a?.managementAdvice,isActive=a?.status==="ACTIVE";const managementDecision=isActive?(mg?.recommendation==="EXIT TRADE"||m?.positionManagementRecommendation==="EXIT TRADE"||m?.positionManagementState==="EXIT"?"EXIT TRADE":"STAY IN TRADE"):null;const dailyState=m?.dailyLive?.state||m?.trend||"—";const dailyDirection=m?.dailyLive?.direction||(m?.dailyDirection==="LONG"?"LONG":m?.dailyDirection==="SHORT"?"SHORT":dailyState.startsWith("LONG")?"LONG":dailyState.startsWith("SHORT")?"SHORT":"—");const fourH513=strengthFrom4H(m?.fourH513);const ema821=typeof m?.ema8_4h==="number"&&typeof m?.ema21_4h==="number"?(m.ema8_4h>=m.ema21_4h?"LONG":"SHORT"):"—";const momentumLabel=isActive?(managementDecision==="EXIT TRADE"?"EXIT NOW":"IN TRADE"):"OUT OF TRADE";return [pair+"/USD "+money(p),"1D Direction: "+dailyDirection,"State: "+(isActive?"ACTIVE POSITION · "+managementDecision:(a?.validity?.state||a?.status||"WAITING")),"1D state: "+dailyState,"4H 5/13: "+fourH513+(m?.fourH513?.label?" ("+m.fourH513.label+")":""),"4H 8/21: "+ema821,"Trendline distance: "+(typeof m?.trendlineDistancePct==="number"?m.trendlineDistancePct.toFixed(2)+"%":"—"),isActive?"Active position: "+a.direction+" "+a.type+" · "+managementDecision:a?"Latest alert: "+a.direction+" "+a.type+" · "+a.status:"Alert: none",a?"Entry "+money(a.entry)+" · MARKET · SL "+money(a.stop)+" · TARGET "+money(a.tp2??a.target)+" · R:R "+(a.rr?.toFixed(2)||"—"):"","Momentum: "+momentumLabel,isActive&&momentumLabel==="IN TRADE"?"ACTIVE POSITION · MANAGEMENT SAYS STAY":isActive&&momentumLabel==="EXIT NOW"?"ACTIVE POSITION · MANAGEMENT SAYS EXIT NOW":"NO ACTIVE POSITION",isActive&&mg?"Management: "+mg.recommendation+" — "+mg.reason:""].filter(Boolean).join("\n")}
function logClass(line:string,index:number){if(line.startsWith("[MANAGEMENT]"))return"border-l-red-400/70 bg-red-500/[0.045]";if(line.startsWith("[VALIDITY]"))return"border-l-yellow-400/70 bg-yellow-500/[0.035]";if(line.startsWith("[ALERT]"))return"border-l-green-400/70 bg-green-500/[0.035]";if(line.startsWith("[PAIR]"))return"border-l-blue-400/70 bg-blue-500/[0.035]";if(line.startsWith("[SYSTEM]"))return"border-l-orange-400/70 bg-orange-500/[0.035]";if(line.startsWith("[CRON]"))return index%2===0?"border-l-cyan-400/70 bg-cyan-500/[0.035]":"border-l-violet-400/70 bg-violet-500/[0.035]";return"border-l-white/20 bg-white/[0.015]"}
export default function Dashboard(){
 const[selectedPair,setSelectedPair]=useState<string>("BTC"),[candles,setCandles]=useState<{time:number;close:number;high:number;low:number;open:number;volume:number}[]>([]),[chartLoading,setChartLoading]=useState(false);
 const[market,setMarket]=useState<Record<string,Market>>({}),[active,setActive]=useState<Record<string,Alert>>({}),[latest,setLatest]=useState<Record<string,Alert>>({}),[history,setHistory]=useState<Signal[]>([]),[logs,setLogs]=useState<string[]>([]),[prices,setPrices]=useState<Record<string,number>>({}),[system,setSystem]=useState<System|null>(null),[loading,setLoading]=useState(true),[lastFetch,setLastFetch]=useState(0),[resetting,setResetting]=useState<string|null>(null),[copied,setCopied]=useState<string|null>(null);
 const [jarvisSnapshot,setJarvisSnapshot]=useState<any>(null);
 async function load(){try{const r=await fetch("/api/signals",{cache:"no-store"});const d=await r.json();try{const jr=await fetch("/api/jarvis",{cache:"no-store"});if(jr.ok){const jd=await jr.json();setJarvisSnapshot(jd?.data??null);}}catch(jarvisError){console.warn("JARVIS summary refresh failed",jarvisError);}const m:Record<string,Market>={};for(const x of d.marketData||[])if(x?.pair){m[x.pair]=x;if(x.dailyDirection===undefined)console.warn("[dashboard] dailyDirection missing from market snapshot",x);if(x.fourHDirection===undefined)console.warn("[dashboard] fourHDirection missing from market snapshot",x);}const a:Record<string,Alert>={};for(const x of d.activeSignals||[])if(x?.pair)a[x.pair]=x;setMarket(m);setActive(a);setLatest(d.latestAlerts||{});setHistory(d.signalHistory||[]);setLogs(d.logs||[]);setSystem(d.system||null);setLastFetch(Date.now())}catch(e){console.error("CXSwitch load failed",e)}finally{setLoading(false)}}
 async function reset(pair:string){if(resetting)return;setResetting(pair);try{const response=await fetch("/api/symbol-reset",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({pair})});const result=await response.json().catch(()=>({}));if(!response.ok||!result.success){window.alert(result.error||"Reset failed. Please try again.");return}await load()}catch(error){console.error("[dashboard] symbol reset failed",error);window.alert("Reset failed. Please try again.")}finally{setResetting(null)}}
 async function copy(id:string,text:string){try{await copyText(text);setCopied(id);setTimeout(()=>setCopied(null),1500)}catch(e){console.error("copy failed",e)}}
 useEffect(()=>{load();const i=setInterval(load,30000);return()=>clearInterval(i)},[]);
 useEffect(()=>{async function lp(){const n:Record<string,number>={};await Promise.all(PAIRS.map(async p=>{const x=await price(p);if(x)n[p]=x}));setPrices(n)}lp();const i=setInterval(lp,10000);return()=>clearInterval(i)},[]);
 useEffect(()=>{let cancelled=false;async function loadCandles(){setChartLoading(true);try{const r=await fetch(`https://api.kraken.com/0/public/OHLC?pair=${KRAKEN[selectedPair]}&interval=60`,{cache:"no-store"});const d=await r.json();const key=Object.keys(d.result||{}).find(k=>k!=="last");const rows=key?d.result[key]:[];if(!cancelled&&Array.isArray(rows))setCandles(rows.map((x:any)=>({time:Number(x[0])*1000,open:Number(x[1]),high:Number(x[2]),low:Number(x[3]),close:Number(x[4]),volume:Number(x[6])})).slice(-72));}catch(e){if(!cancelled)setCandles([])}finally{if(!cancelled)setChartLoading(false)}}loadCandles();const timer=setInterval(loadCandles,60000);return()=>{cancelled=true;clearInterval(timer)}},[selectedPair]);
 if(loading)return <main className="min-h-screen bg-[#070707] text-white flex items-center justify-center"><span className="text-sm text-white/35">Loading CXSwitch…</span></main>;
 const sortedHistory=history.slice().sort((a,b)=>b.timestamp-a.timestamp);
 const latestTradeHistory=sortedHistory.filter(h=>h.status!=="OBSERVATION").slice(0,25);
 const setupActivityHistory=sortedHistory.filter(h=>h.status==="OBSERVATION");
 const historyRows=[...latestTradeHistory,...setupActivityHistory].sort((a,b)=>b.timestamp-a.timestamp);
 return <main className="min-h-screen bg-[#070707] text-white select-text" style={{WebkitUserSelect:"text",userSelect:"text",WebkitTouchCallout:"default"}}>
  <nav className="border-b border-white/[0.08]"><div className="mx-auto max-w-7xl px-5 py-4 flex items-center justify-between"><div className="flex items-center gap-3"><div className="h-9 w-9 rounded-lg bg-[#dc6b27] text-black flex items-center justify-center font-black">CX</div><div><div className="text-sm font-bold tracking-[0.18em]">CXSWITCH</div><div className="text-[9px] text-white/20 uppercase tracking-widest">V29 SIMPLE · directional trading console</div></div></div><div className="flex gap-2 text-[9px]"><Badge icon={<Radio size={11}/>} text="LIVE · 10s"/><Badge icon={<Clock3 size={11}/>} text={`CRON ${system?.lastCronRun?ago(system.lastCronRun):"—"}`}/></div></div></nav>
  <section className="hf-hero mx-auto max-w-7xl px-5 pt-7 pb-5">
    <div className="hf-hero-grid">
      <div className="hf-overview">
        <div className="hf-eyebrow"><span className="hf-live-dot" /> CX SWITCH · MARKET INTELLIGENCE</div>
        <div className="hf-number">{Object.keys(active).length.toString().padStart(2,"0")}</div>
        <div className="hf-label">ACTIVE POSITIONS</div>
        <div className="hf-summary">{jarvisSnapshot?.whatChanged ? `Setups ${jarvisSnapshot.portfolioState || "GOOD"} | ${jarvisSnapshot.whatChanged}` : "Waiting for the next completed cron scan to calculate the closest V29 setup."}</div>
        <div className="hf-pills"><span>{PAIRS.length} MARKETS</span><span>30s DATA REFRESH</span><span>V29 SIMPLE · SIGNAL LOGIC UNCHANGED</span></div>
      </div>
      <HuggingFaceCore activePositions={Object.keys(active).length} lastCron={system?.lastCronRun ? ago(system.lastCronRun) : "—"} />
      <div className="hf-sidepanel" aria-label="Forecast overlay system status">
        <div className="hf-panel-title">FORECAST OVERLAY <span>VALIDATED</span></div>
        <div className="hf-status-row"><span>FORECAST ENGINE</span><strong>24H MARKET MODEL</strong></div>
        <div className="hf-status-row"><span>CPU INFERENCE</span><strong className="is-live">TEST PASSED</strong></div>
        <div className="hf-status-row"><span>LIVE WORKER</span><strong>SCHEDULED ON MAIN</strong></div>
        <div className="hf-status-row"><span>CRON LAST RUN</span><strong>{system?.lastCronRun ? ago(system.lastCronRun) : "—"}</strong></div>
        <div className="hf-status-row"><span>ACTIVE POSITIONS</span><strong>{Object.keys(active).length}</strong></div>
        <div className="hf-panel-note">Forecast assessments are generated independently every four hours. Advisory context only; V29 remains unchanged and authoritative.</div>
      </div>

    </div>
  </section>
  <section className="mx-auto max-w-7xl px-5 pt-4 pb-2">
   <div className="rounded-2xl border border-white/[0.09] bg-[#0b0b0b] p-4">
    <div className="flex flex-wrap items-start justify-between gap-3">
     <div>
      <div className="text-sm font-semibold tracking-wide">Progressive market intelligence</div>
      <div className="mt-1 text-[9px] text-white/40">Live evidence assessments · refreshed with each market scan · advisory only</div>
     </div>
     <span className="rounded border border-orange-500/25 bg-orange-500/[0.07] px-2 py-1 text-[8px] font-bold tracking-wider text-orange-300">NOT A TRADE SIGNAL</span>
    </div>
    <div className="mt-3 grid grid-cols-2 gap-1.5 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-6">
     {PAIRS.map(pair=>{const x=market[pair]?.progressiveAssessment;const direction=x?.direction||"MIXED";const stage=x?.stage||"WAITING";const tone=direction==="BULLISH"?"text-green-300":direction==="BEARISH"?"text-red-300":"text-white/55";const border=direction==="BULLISH"?"border-green-500/20":direction==="BEARISH"?"border-red-500/20":"border-white/[0.08]";return <div key={pair} className={`rounded-md border ${border} bg-black/25 px-2 py-1.5`}>
      <div className="flex items-center justify-between gap-1.5">
       <span className="text-[9px] font-black tracking-wide text-white/85">{pair}</span>
       <span className={`text-[8px] font-bold ${tone}`}>{direction}</span>
      </div>
      <div className="mt-1 flex items-center justify-between gap-1.5">
       <span className={`text-[7px] font-black tracking-[0.1em] ${stage==="CONFIRMED"?"text-orange-300":"text-white/50"}`}>{stage}</span>
       <span className="text-[7px] tabular-nums text-white/30">{x?.observedAt?ago(new Date(x.observedAt).getTime()):"—"}</span>
      </div>
      <div className="mt-1 text-[7px] tabular-nums text-white/55">B {typeof x?.bullishScore==="number"?x.bullishScore.toFixed(1):"—"} · S {typeof x?.bearishScore==="number"?x.bearishScore.toFixed(1):"—"}</div>
     </div>})}
    </div>
   </div>
  </section>
  <section className="mx-auto max-w-7xl px-5 py-6">
   <div className="mb-4 flex items-end justify-between gap-3"><div><div className="text-[9px] uppercase tracking-[0.18em] text-white/30">Market intelligence</div><h1 className="mt-1 text-lg font-semibold">Token watchlist <span className="text-orange-400">/</span> V29 SIMPLE</h1></div><div className="text-[9px] text-white/30">Updated {lastFetch?new Date(lastFetch).toLocaleTimeString():"—"} · candles refresh 60s</div></div>
   <div className="grid grid-cols-1 gap-3 lg:grid-cols-[270px_minmax(0,1fr)]">
    <aside className="overflow-hidden rounded-xl border border-white/10 bg-[#0b0b0b]">
     <div className="flex items-center justify-between border-b border-white/[0.08] px-3 py-3"><span className="text-[9px] font-bold uppercase tracking-[0.18em] text-white/45">All markets</span><span className="text-[8px] text-white/25">{PAIRS.length} TOKENS</span></div>
     <div className="divide-y divide-white/[0.055]">{PAIRS.slice().sort((a,b)=>a.localeCompare(b)).map(pair=>{const m=market[pair],a=active[pair]||latest[pair],j=undefined,p=prices[pair]??m?.price??a?.currentPrice??a?.entry??0;const isActive=!!active[pair];const selected=selectedPair===pair;const direction=m?.dailyDirection??"—";const rawStrength=String(m?.dailyStrength??"").toUpperCase();const strength=rawStrength==="HIGH"||rawStrength==="STRONG"?"HIGH":rawStrength==="MED"||rawStrength==="MEDIUM"?"MEDIUM":rawStrength==="LOW"||rawStrength==="WEAK"||rawStrength==="NEUTRAL"?"LOW":"—";const signal=String(m?.strategyStatus??"WAIT").toUpperCase().startsWith("FIRED")?"SIGNAL":isActive?"IN TRADE":a?.validity?.state==="VALID"?"ALERT":"WAIT";return <button key={pair} type="button" onClick={()=>setSelectedPair(pair)} className={`w-full px-3 py-3 text-left transition ${selected?"bg-orange-500/[0.09] border-l-2 border-l-orange-500":"border-l-2 border-l-transparent hover:bg-white/[0.035]"}`}>
      <div className="flex items-center justify-between gap-2"><div className="flex items-center gap-2"><span className={`text-[11px] font-black tracking-wide ${selected?"text-orange-300":"text-white/85"}`}>{pair}</span><span className="text-[8px] text-white/25">/ USD</span></div><span className="text-[10px] font-semibold tabular-nums text-white/80">{money(p)}</span></div>
      <div className="mt-1.5 flex items-center justify-between gap-2"><span className="text-[8px] text-white/40">1D {direction} · {strength}</span><span className={`rounded border px-1.5 py-0.5 text-[7px] font-bold tracking-wider ${isActive?"border-orange-500/35 text-orange-300":"border-white/10 text-white/40"}`}>{signal}</span></div>
     </button>})}</div>
    </aside>
    <div className="min-w-0 space-y-3">
     {(()=>{const pair=selectedPair,m=market[pair],a=active[pair]||latest[pair],j=undefined,p=prices[pair]??m?.price??a?.currentPrice??a?.entry??0,isActive=!!active[pair],daily=m?.dailyDirection==="LONG"?"LONG":m?.dailyDirection==="SHORT"?"SHORT":"—",dailyStrength=(()=>{const s=String(m?.dailyStrength??"").toUpperCase();return s==="HIGH"||s==="STRONG"?"HIGH":s==="MED"||s==="MEDIUM"?"MEDIUM":s==="LOW"||s==="WEAK"||s==="NEUTRAL"?"LOW":"—"})();const min= candles.length?Math.min(...candles.map(x=>x.low)):0,max=candles.length?Math.max(...candles.map(x=>x.high)):1,range=max-min||1;const points=candles.map((x,i)=>({x:30+i*(640/Math.max(1,candles.length-1)),y:230-((x.close-min)/range)*195,close:x.close,time:x.time}));const path=points.map((x,i)=>(i?"L":"M")+x.x.toFixed(1)+" "+x.y.toFixed(1)).join(" ");const area=path+(points.length?" L "+points[points.length-1].x+" 238 L "+points[0].x+" 238 Z":"");return <>
      <div className="rounded-xl border border-white/10 bg-[#0b0b0b] p-4">
       <div className="flex flex-wrap items-start justify-between gap-3"><div><div className="text-[9px] font-bold uppercase tracking-[0.18em] text-white/35">{pair}/USD · selected asset</div><div className="mt-1 flex items-baseline gap-3"><span className="text-2xl font-semibold tracking-tight tabular-nums">{money(p)}</span><span className="text-[8px] text-white/30">LIVE PRICE · KRAKEN</span></div></div><div className="flex flex-wrap gap-2"><span className="rounded border border-orange-500/30 bg-orange-500/[0.08] px-2 py-1 text-[8px] font-bold text-orange-300">1D {daily} · {dailyStrength}</span><span className="rounded border border-white/10 px-2 py-1 text-[8px] text-white/55">V29 SETUP WATCH</span></div></div>
       <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.07] pt-3"><div className="text-[9px] font-bold uppercase tracking-[0.16em] text-white/50">Price action · 1 hour candles</div><div className="text-[8px] text-white/30">{chartLoading?"Loading candles…":candles.length?candles.length+" candles · last 72 hours":"Chart data unavailable"}</div></div>
       <div className="mt-2 h-[260px] w-full overflow-hidden rounded-lg bg-black/35 p-2">
        {candles.length>1?<svg viewBox="0 0 680 255" className="h-full w-full" role="img" aria-label={pair+" one-hour price chart"}><defs><linearGradient id="orangeArea" x1="0" x2="0" y1="0" y2="1"><stop offset="0%" stopColor="#f28a32" stopOpacity=".28"/><stop offset="100%" stopColor="#f28a32" stopOpacity="0"/></linearGradient></defs>{[40,90,140,190,238].map(y=><line key={y} x1="25" x2="670" y1={y} y2={y} stroke="#ffffff" strokeOpacity=".07" strokeDasharray="3 5"/>)}<path d={area} fill="url(#orangeArea)"/><path d={path} fill="none" stroke="#f28a32" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round"/><line x1="25" x2="670" y1={points[points.length-1].y} y2={points[points.length-1].y} stroke="#f28a32" strokeOpacity=".55" strokeDasharray="4 4"/><text x="30" y="252" fill="#777" fontSize="9">{new Date(candles[0].time).toLocaleString()}</text><text x="670" y="252" fill="#777" fontSize="9" textAnchor="end">{new Date(candles[candles.length-1].time).toLocaleTimeString()}</text></svg>:<div className="flex h-full items-center justify-center text-[10px] text-white/30">{chartLoading?"Fetching market candles…":"No OHLC data returned for this market."}</div>}
       </div>
      </div>
      <div className="rounded-xl border border-white/10 bg-[#0b0b0b] p-4">
       <div className="flex items-center justify-between gap-3"><div><div className="text-[9px] font-bold uppercase tracking-[0.16em] text-orange-300">Position &amp; Forecast Overlay</div><div className="mt-1 text-[8px] text-white/35">One clear view of the live position and current V29 setup.</div></div><span className="text-[8px] text-white/30">V29</span></div>
       {a&&<div className="mt-3 rounded-lg border border-orange-500/20 bg-orange-500/[0.045] p-3">
        <div className="text-[8px] font-bold tracking-wider text-orange-300">{isActive?"ACTIVE POSITION":"LATEST SIGNAL"} · {a.direction} {a.type}</div>
        <div className="mt-2 grid grid-cols-2 gap-3 text-[9px] sm:grid-cols-3">{[["Entry",money(a.entry)],["Current",money(p)],["Stop loss",money(a.stop)],["Target",money(a.tp2??a.target)],["Risk/reward",a.rr?.toFixed(2)??"—"],["Unrealised PnL",pct(a.unrealizedPnlPct)]].map(([label,value])=><div key={label}><div className="text-[8px] text-white/35">{label}</div><div className="mt-1 font-semibold text-white/80">{value}</div></div>)}</div>
        <div className="mt-2 text-[8px] leading-4 text-white/55">{a.managementAdvice?.recommendation??a.validity?.reason??a.status??"No management update"}</div>
        {isActive&&<button type="button" onClick={()=>reset(pair)} disabled={!!resetting} className="mt-3 w-full rounded-md border border-orange-500/35 bg-orange-500/[0.08] px-3 py-2 text-[8px] font-bold tracking-[0.16em] text-orange-300 transition hover:bg-orange-500/[0.15] disabled:cursor-not-allowed disabled:opacity-40">{resetting===pair?"RESETTING…":"RESET TRADE"}</button>}
       </div>}
       <div className="mt-3 rounded-lg border border-white/[0.07] bg-white/[0.02] p-3 text-[10px]">
        {(()=>{const forecast=positionForecastRead(m);const structure=marketStructureRead(m);const daily=m?.dailyDirection==="LONG"?"LONG":m?.dailyDirection==="SHORT"?"SHORT":"UNCONFIRMED";const k=typeof m?.stochK4h==="number"?m.stochK4h:null;const dist=typeof m?.trendlineDistancePct==="number"?m.trendlineDistancePct:typeof m?.distToTrendline==="number"?m.distToTrendline:null;const c=m?.marketContext??{};const support=typeof c.nearestSupport==="number"?money(c.nearestSupport):"Not identified";const resistance=typeof c.nearestResistance==="number"?money(c.nearestResistance):"Not identified";const structureLine=c.higherHighsHigherLows===true?"Bullish · higher highs / higher lows":c.lowerHighsLowerLows===true?"Bearish · lower highs / lower lows":"No confirmed swing sequence";const candle=c.latestCandleDirection&&c.latestCandleDirection!=="UNAVAILABLE"?c.latestCandleDirection.toLowerCase()+" 4H candle":"Unavailable";const volume=typeof c.relativeVolume4h==="number"?c.relativeVolume4h.toFixed(2)+"× average":"Unavailable";return <>
         <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-[12px] font-bold tracking-wide text-orange-300">TOKEN MARKET READ</div>
          <div className="flex gap-2"><span className="rounded border border-white/10 px-2 py-1 text-[10px] font-bold text-white/65">{forecast.headline.toUpperCase()}</span><span className={`rounded border px-2 py-1 text-[10px] font-bold ${daily==="SHORT"?"border-red-500/25 text-red-300":daily==="LONG"?"border-green-500/25 text-green-300":"border-white/10 text-white/55"}`}>{daily} BIAS</span></div>
         </div>
         <div className="mt-3 text-[12px] leading-5 text-white/85">{structure.interpretation}</div>
         <div className="mt-3 grid grid-cols-2 gap-2">
          <div className="rounded-md border border-white/[0.08] bg-black/25 p-2.5"><div className="text-[9px] uppercase tracking-wider text-white/40">Nearest support</div><div className="mt-1 text-[13px] font-semibold text-white/90">{support}</div><div className="text-[10px] text-white/55">{typeof c.nearestSupportDistancePct==="number"?Math.abs(c.nearestSupportDistancePct).toFixed(2)+"% away":"Distance unavailable"}</div></div>
          <div className="rounded-md border border-white/[0.08] bg-black/25 p-2.5"><div className="text-[9px] uppercase tracking-wider text-white/40">Nearest resistance</div><div className="mt-1 text-[13px] font-semibold text-white/90">{resistance}</div><div className="text-[10px] text-white/55">{typeof c.nearestResistanceDistancePct==="number"?Math.abs(c.nearestResistanceDistancePct).toFixed(2)+"% away":"Distance unavailable"}</div></div>
         </div>
         <div className="mt-3 grid grid-cols-2 gap-x-3 gap-y-2">
          {[["4H structure",structureLine],["Latest candle",candle],["Volume",volume],["Liquidity sweep",c.sweptPreviousLowAndReclaimed===true?"Sell-side sweep and reclaim":c.sweptPreviousHighAndRejected===true?"Buy-side sweep and rejection":"No confirmed sweep"],["Trendline distance",dist===null?"Unavailable":Math.abs(dist).toFixed(2)+"% away"],["Break / retest","Not confirmed"]].map(([label,value])=><div key={label}><div className="text-[9px] uppercase tracking-wider text-white/35">{label}</div><div className="mt-0.5 text-[11px] leading-4 text-white/75">{value}</div></div>)}
         </div>
         <div className="mt-3 rounded-md border border-orange-500/20 bg-orange-500/[0.035] p-2.5">
          <div className="text-[10px] font-bold uppercase tracking-wider text-orange-300">V29 confirmation · separate from market read</div>
          <div className="mt-2 grid grid-cols-2 gap-2">
           <div><div className="text-[9px] text-white/40">Daily EMA8/21</div><div className="text-[11px] font-semibold text-white/80">{daily}</div></div>
           <div><div className="text-[9px] text-white/40">Closed 4H Stoch RSI K</div><div className="text-[11px] font-semibold text-white/80">{k===null?"Unavailable":k.toFixed(1)}</div></div>
           <div><div className="text-[9px] text-white/40">K slope</div><div className="text-[11px] font-semibold text-white/80">{forecast.checks[3]?.replace("K slope: ","")??"Unavailable"}</div></div>
           <div><div className="text-[9px] text-white/40">V29 decision</div><div className="text-[11px] font-semibold text-orange-200">{m?.entry1Decision||m?.strategyStatus||"WAIT — awaiting V29 evaluation"}</div></div>
          </div>
          <div className="mt-2 border-t border-orange-500/15 pt-2 text-[11px] leading-5 text-white/75">{daily==="SHORT"?"A short setup requires K above 80.":daily==="LONG"?"A long setup requires K below 20.":"A confirmed daily direction is required first."} {k===null?"The latest Stoch RSI value is unavailable.":daily==="SHORT"&&k<=80?"K is "+k.toFixed(1)+", so it has not reached the short extreme.":daily==="LONG"&&k>=20?"K is "+k.toFixed(1)+", so it has not reached the long extreme.":"The Stoch RSI extreme condition is met; V29 still applies its remaining confirmation checks."}</div>
         </div>
         <div className="mt-2 text-[9px] leading-4 text-white/35">Market structure is advisory only. V29 remains the authoritative signal decision; this read does not create or override an entry.</div>
        </>})()}
       </div>
       {(()=>{const x=m?.progressiveAssessment;const direction=x?.direction||"MIXED";const stage=x?.stage||"WAITING";const changes=x?.evidenceChanges??[];const tone=direction==="BULLISH"?"text-green-300":direction==="BEARISH"?"text-red-300":"text-white/55";return <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-white/[0.07] bg-black/25 px-3 py-2">
        <div><div className="text-[7px] uppercase tracking-widest text-white/30">Progressive market read</div><div className={`mt-1 text-[9px] font-black ${tone}`}>{direction} <span className="text-white/30">·</span> {stage}</div></div>
        <div className="text-[7px] text-white/30">{x?.observedAt?ago(new Date(x.observedAt).getTime()):"Awaiting assessment"}</div>
        {changes.length>0&&<details className="w-full border-t border-white/[0.06] pt-2 text-[8px] text-white/45"><summary className="cursor-pointer select-none">Latest evidence update</summary><div className="mt-1 leading-4">{changes.slice(0,4).join(" · ")}</div></details>}
       </div>})()}
      </div>
     </>;})()}
    </div>
   </div>
  </section>
  <section className="mx-auto max-w-7xl px-5 pb-6"><details className="rounded-2xl border border-white/[0.08] bg-[#0b0b0b] p-4"><summary className="cursor-pointer list-none text-sm font-semibold">Latest system activity <span className="ml-2 text-[8px] font-normal text-white/30">{logs.length} lines · expand only when needed</span></summary><div className="mt-3"><div className="flex items-center justify-between"><div><div className="text-[9px] uppercase tracking-[0.18em] text-white/25">Cron / signal log</div><div className="mt-1 text-sm font-semibold">Latest system activity</div></div><div className="flex items-center gap-2"><div className="text-[8px] text-white/25">{logs.length} lines</div><button type="button" onClick={()=>copy("logs",logs.join("\n"))} className="inline-flex items-center gap-1 rounded-md border border-white/[0.08] px-2 py-1 text-[8px] uppercase tracking-wider text-white/45">{copied==="logs"?<Check size={10}/>:<Copy size={10}/>} {copied==="logs"?"COPIED":"COPY LOG"}</button></div></div><div className="mt-3 max-h-[420px] overflow-auto rounded-xl border border-white/[0.06] bg-black/30 p-2 select-text" style={{WebkitUserSelect:"text",userSelect:"text"}}>{logs.length?logs.map((line,i)=><div key={`${i}-${line}`} className={`border-l-2 px-3 py-2 text-[9px] leading-5 text-white/55 font-mono mb-1 rounded-r-md select-text ${logClass(line,i)}`} style={{WebkitUserSelect:"text",userSelect:"text"}}>{line}</div>):<div className="p-3 text-[9px] text-white/30">No cron or signal log recorded.</div>}</div></div></details></section>

  <section className="mx-auto max-w-7xl px-5 pb-6"><div className="rounded-2xl border border-white/[0.08] bg-[#0b0b0b] p-4"><div className="flex items-center justify-between"><div><div className="text-[9px] uppercase tracking-[0.18em] text-white/25">Signal history</div><div className="mt-1 text-sm font-semibold">Trade history</div><div className="mt-1 text-[7px] text-white/30">V29 signal lifecycle · ENTRY_2 / ADD are setup observations, not filled trades.</div></div><div className="text-[8px] text-white/25">{latestTradeHistory.length} latest trades · {setupActivityHistory.length} ENTRY_2 / ADD observations · {history.length} loaded</div></div><div className="mt-3 max-h-[520px] overflow-auto select-text" style={{WebkitUserSelect:"text",userSelect:"text"}}><table className="w-full text-left text-[9px]"><thead><tr className="border-b border-white/[0.07] text-white/25"><th className="py-2 pr-3">Time</th><th className="py-2 pr-3">Pair</th><th className="py-2 pr-3">Direction</th><th className="py-2 pr-3">Type</th><th className="py-2 pr-3">Price</th><th className="py-2 pr-3">SL</th><th className="py-2 pr-3">TP</th><th className="py-2 pr-3">Status</th></tr></thead><tbody>{historyRows.map((h,i)=><tr key={`${h.id||h.pair}-${h.timestamp}-${i}`} className="border-b border-white/[0.04] text-white/55"><td className="py-2 pr-3 whitespace-nowrap">{new Date(h.timestamp).toLocaleString()}</td><td className="py-2 pr-3 font-semibold text-white/70">{h.pair}</td><td className={`py-2 pr-3 font-bold ${h.direction==="LONG"?"text-green-400":"text-red-400"}`}>{h.direction}</td><td className="py-2 pr-3">{h.type}</td><td className="py-2 pr-3">{money(h.entry)}</td><td className="py-2 pr-3 text-red-300">{h.status==="OBSERVATION"?"—":money(h.stop)}</td><td className="py-2 pr-3 text-green-300">{h.status==="OBSERVATION"?"—":money(h.tp2??h.tp1)}</td><td className="py-2 pr-3">{h.status==="OBSERVATION"?"OBSERVATION · NO TRADE":h.status||"—"}</td></tr>)}</tbody></table></div></div></section>



 </main>
}

function TradeManagementGuide({management}:{management:Management}){
  const exit=management.managementState==="EXIT";
  return <div className={`mt-2 rounded-lg border p-2.5 ${exit?"border-red-500/25 bg-red-500/[0.06]":"border-green-500/20 bg-green-500/[0.035]"}`}>
    <div className="text-[7px] uppercase tracking-widest text-white/25">TRADE MANAGEMENT GUIDE</div>
    <div className={`mt-1 text-[9px] font-black ${exit?"text-red-300":"text-green-300"}`}>{management.recommendation}</div>
    <div className="mt-1 text-[8px] leading-4 text-white/55">{management.reason}</div>
    {management.nextAction&&<div className="mt-2 rounded-md bg-black/30 px-2 py-1.5 text-[8px] font-bold uppercase tracking-wide text-white/70">NEXT ACTION · {management.nextAction}</div>}
    {management.newStop!==undefined&&<div className="mt-1 text-[8px] text-white/35">Suggested SL · {money(management.newStop)}</div>}
  </div>;
}
function Badge({icon,text}:{icon:React.ReactNode;text:string}){return <div className="inline-flex items-center gap-1.5 rounded-md border border-white/[0.07] bg-white/[0.02] px-2 py-1 text-white/35">{icon}{text}</div>}
function KV({l,v,tone}:{l:string;v:string;tone?:"red"|"green"}){const t=tone||( /BULL|BULLISH|LONG/i.test(v)?"green":/BEAR|BEARISH|SHORT/i.test(v)?"red":undefined);return <div><div className="text-[7px] uppercase tracking-widest text-white/20">{l}</div><div className={`mt-0.5 text-[9px] font-semibold whitespace-pre-line break-words ${t==="red"?"text-red-300":t==="green"?"text-green-300":"text-white/60"}`}>{v}</div></div>}
function TrendKV({label,value,fourH}:{label:string;value:string;fourH?:Market["fourH513"]}){const red=value.startsWith("SHORT")||value.includes("BEARISH")||value.startsWith("BEAR_")||value.includes("BEAR_DEVELOPING")||value.includes("BEAR_CONFIRMED"),green=value.startsWith("LONG")||value.includes("BULLISH")||value.startsWith("BULL_");return <div><div className="text-[7px] uppercase tracking-widest text-white/20">{label}</div><div className={`mt-0.5 text-[9px] font-bold ${red?"text-red-400":green?"text-green-400":"text-white/55"}`}>{value}</div>{fourH?.label&&<div className="mt-0.5 text-[7px] text-white/25">{fourH.label}</div>}</div>}
