#!/usr/bin/env node
/**
 * Read-only historical comparison: V29 SIMPLE vs three historical reversal
 * entry families. Uses Binance public spot 15m archives so the May 29 model's
 * 15m EMA recovery can be replayed over the same 120-day window as 4H models.
 * All four models share the same next-4H-open fill and 2 ATR stop / 5 ATR
 * target to isolate entry quality. This is NOT a production strategy change.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

const SYMBOLS = ["BTCUSDT","ETHUSDT","SOLUSDT","HYPEUSDT","DOGEUSDT","LINKUSDT","ZECUSDT","VIRTUALUSDT","NEARUSDT","SUIUSDT"];
const MONTHS = ["2026-08","2026-09","2026-10","2026-11"];
const COST_BPS = 20;
const COMMON_OOS_START = Date.parse("2026-11-01T00:00:00.000Z");
const INTERVAL4H = 4 * 60 * 60 * 1000;
const INTERVAL15M = 15 * 60 * 1000;
const mean = xs => xs.length ? xs.reduce((a,b)=>a+b,0)/xs.length : 0;

function ema(xs,p){ if(!xs.length)return []; const k=2/(p+1),o=[xs[0]]; for(let i=1;i<xs.length;i++)o.push(xs[i]*k+o[i-1]*(1-k)); return o; }
function sma(xs,p){ return xs.length>=p ? mean(xs.slice(-p)) : NaN; }
function rsiSeries(xs,p=14){
  if(xs.length<=p)return [];
  let g=0,l=0; for(let i=1;i<=p;i++){const d=xs[i]-xs[i-1];if(d>0)g+=d;else l-=d;}
  let ag=g/p,al=l/p,out=[al===0?100:100-100/(1+ag/al)];
  for(let i=p+1;i<xs.length;i++){const d=xs[i]-xs[i-1];ag=(ag*(p-1)+Math.max(d,0))/p;al=(al*(p-1)+Math.max(-d,0))/p;out.push(al===0?100:100-100/(1+ag/al));}
  return out;
}
function stoch(xs){
  const rv=rsiSeries(xs),raw=[],k=[];
  for(let i=13;i<rv.length;i++){const w=rv.slice(i-13,i+1),lo=Math.min(...w),hi=Math.max(...w);raw.push(hi===lo?50:(rv[i]-lo)/(hi-lo)*100);}
  for(let i=2;i<raw.length;i++)k.push(mean(raw.slice(i-2,i+1)));
  const d=k.length>=3?mean(k.slice(-3)):50;
  return {k:Math.round((k.at(-1)??50)*10)/10,d:Math.round(d*10)/10,prevK:Math.round((k.at(-2)??50)*10)/10};
}
// Exact legacy May-29 "StochRSI" helper was a 14-change RSI value, not true StochRSI.
function may29LegacyK(candles){
  if(candles.length<14)return 50;
  const closes=candles.map(x=>x.close);let gains=0,losses=0;
  for(let i=closes.length-14;i<closes.length;i++){const d=closes[i]-(i>0?closes[i-1]:closes[i]);if(d>0)gains+=d;else losses-=d;}
  const ag=gains/14,al=losses/14,rs=ag/(al||0.0001);
  return Math.round(Math.max(0,Math.min(100,100-100/(1+rs))));
}
function atr(c,p=14){
  const tr=[];for(let i=Math.max(1,c.length-p);i<c.length;i++){const x=c[i],q=c[i-1];tr.push(Math.max(x.high-x.low,Math.abs(x.high-q.close),Math.abs(x.low-q.close)));}
  return mean(tr);
}
function adx(c,p=14){
  if(c.length<p+2)return 0;
  const tr=[],plus=[],minus=[];
  for(let i=1;i<c.length;i++){const x=c[i],q=c[i-1];tr.push(Math.max(x.high-x.low,Math.abs(x.high-q.close),Math.abs(x.low-q.close)));const u=x.high-q.high,d=q.low-x.low;plus.push(u>d?Math.max(u,0):0);minus.push(d>u?Math.max(d,0):0);}
  const w=a=>{const out=[mean(a.slice(0,p))];for(let i=p;i<a.length;i++)out.push((out.at(-1)*(p-1)+a[i])/p);return out;};
  const t=w(tr),pd=w(plus),md=w(minus),dx=t.map((v,i)=>{const a=pd[i]/(v||1)*100,b=md[i]/(v||1)*100;return a+b?Math.abs(a-b)/(a+b)*100:0;});
  return mean(w(dx).slice(-p));
}
function aggregate(candles,interval){
  const groups=new Map();
  for(const x of candles){const t=Math.floor(x.timestamp/interval)*interval;if(!groups.has(t))groups.set(t,[]);groups.get(t).push(x);}
  return [...groups.entries()].sort((a,b)=>a[0]-b[0]).filter(([,b])=>b.length===interval/INTERVAL15M).map(([timestamp,b])=>({timestamp,open:b[0].open,high:Math.max(...b.map(x=>x.high)),low:Math.min(...b.map(x=>x.low)),close:b.at(-1).close,volume:b.reduce((s,x)=>s+x.volume,0)}));
}
function dailyBars(c4){
  const m=new Map();for(const x of c4){const d=new Date(x.timestamp),k=d.toISOString().slice(0,10);if(!m.has(k))m.set(k,[]);m.get(k).push(x);}
  return [...m.values()].filter(b=>b.length===6).map(b=>({timestamp:b[0].timestamp,open:b[0].open,high:Math.max(...b.map(x=>x.high)),low:Math.min(...b.map(x=>x.low)),close:b.at(-1).close,volume:b.reduce((s,x)=>s+x.volume,0)}));
}
function macro(c4){
  const d=dailyBars(c4);if(d.length<25)return null;const closes=d.map(x=>x.close),a=ema(closes,8).at(-1),b=ema(closes,21).at(-1);return a>b?"LONG":a<b?"SHORT":null;
}
function pivots(c,d){
  const out=[];for(let i=3;i<c.length-3;i++){const x=c[i],lo=x.low<c[i-1].low&&x.low<c[i-2].low&&x.low<c[i+1].low&&x.low<c[i+2].low,hi=x.high>c[i-1].high&&x.high>c[i-2].high&&x.high>c[i+1].high&&x.high>c[i+2].high;if(d==="LONG"&&lo)out.push({index:i,price:x.low});if(d==="SHORT"&&hi)out.push({index:i,price:x.high});}
  return out;
}
function fitLine(ps){
  const n=ps.length;if(n<3)return null;const sx=ps.reduce((s,p)=>s+p.index,0),sy=ps.reduce((s,p)=>s+p.price,0),sxy=ps.reduce((s,p)=>s+p.index*p.price,0),sx2=ps.reduce((s,p)=>s+p.index*p.index,0),den=n*sx2-sx*sx;if(!den)return null;const slope=(n*sxy-sx*sy)/den,intercept=(sy-slope*sx)/n;return{slope,intercept};
}
function trendlineReversal(c4,dir){
  const swingDirection=dir==="LONG"?"SHORT":"LONG";
  const ps=pivots(c4,swingDirection).slice(-5),fit=fitLine(ps);if(!fit)return null;
  const valid=dir==="LONG"?fit.slope<0:fit.slope>0;
  // Reversal is against daily direction: LONG against bearish macro uses ascending support;
  // SHORT against bullish macro uses descending resistance.
  if(!valid)return null;
  return{price:fit.slope*(c4.length-1)+fit.intercept,slope:fit.slope};
}
function legacyReversalTrendline(c4,dailyDirection){
  // Faithful to the original REVERSAL_LONG/SHORT helper: 2-bar pivot
  // confirmation, last five pivots, ordinary least-squares fit (>=2 points).
  const high=dailyDirection==="LONG",ps=[];
  for(let i=2;i<c4.length-2;i++){
    const p=high?c4[i].high:c4[i].low;let ok=true;
    for(let j=1;j<=2;j++) if(high?(p<=c4[i-j].high||p<=c4[i+j].high):(p>=c4[i-j].low||p>=c4[i+j].low))ok=false;
    if(ok)ps.push({index:i,price:p});
  }
  const selected=ps.slice(-5);if(selected.length<2)return null;
  const n=selected.length,sx=selected.reduce((a,x)=>a+x.index,0),sy=selected.reduce((a,x)=>a+x.price,0),sxy=selected.reduce((a,x)=>a+x.index*x.price,0),sx2=selected.reduce((a,x)=>a+x.index*x.index,0),den=n*sx2-sx*sx;
  if(!den)return null;const slope=(n*sxy-sx*sy)/den,intercept=(sy-slope*sx)/n;
  if(high?slope>=0:slope<=0)return null;
  return{slope,price:slope*(c4.length-1)+intercept};
}
function signalFor(name,c4,c15){
  const dir=macro(c4);if(!dir||c4.length<60)return null;
  const last=c4.at(-1),prev=c4.at(-2),prev2=c4.at(-3),closes=c4.map(x=>x.close),st=stoch(closes);
  if(name.startsWith("MAY29_COUNTERTREND")){
    const k=may29LegacyK(c4),fast=sma(c15.map(x=>x.close),8),slow=sma(c15.map(x=>x.close),21),a=adx(c4);
    if(a<20||!Number.isFinite(fast)||!Number.isFinite(slow))return null;
    if(k<20&&fast>slow)return "LONG";
    if(k>80&&fast<slow)return "SHORT";
    return null;
  }
  if(name.startsWith("V28_COUNTERTREND_TRENDLINE_STOCH")){
    const line=legacyReversalTrendline(c4,dir);if(!line)return null;
    const dist=Math.abs(last.close-line.price)/Math.max(last.close,1);
    if(dist>0.012)return null;
    const k=dir==="LONG"?st.k>80&&st.k<st.d:st.k<20&&st.k>st.d;
    const rv=rsiSeries(closes).at(-1)??50,e21=ema(closes,21).at(-1)??last.close;
    const reversalDirection=dir==="LONG"?"SHORT":"LONG";
    const exhausted=reversalDirection==="LONG"?(st.k>=95||rv>=78||last.close>e21*1.03):(st.k<=5||rv<=22||last.close<e21*.97);
    if(!k||exhausted)return null;
    return reversalDirection;
  }
  if(name==="V29_SIMPLE"){
    const k=dir==="LONG"?st.k<20:st.k>80;
    return k?dir:null;
  }
  if(name==="MAY29_COUNTERTREND"){
    const k=may29LegacyK(c4),fast=sma(c15.map(x=>x.close),8),slow=sma(c15.map(x=>x.close),21),a=adx(c4);
    if(a<20||!Number.isFinite(fast)||!Number.isFinite(slow))return null;
    // Historical May 29 override: oversold + 15m bullish recovery for LONG;
    // overbought + 15m bearish turn for SHORT.
    if(k<20&&fast>slow)return "LONG";
    if(k>80&&fast<slow)return "SHORT";
    return null;
  }
  if(name.startsWith("SEP29")){
    const longFailure=last.low>=prev.low||(last.low<prev.low&&last.close>prev.close);
    const shortFailure=last.high<=prev.high||(last.high>prev.high&&last.close<prev.close);
    const longReaction=longFailure&&(last.close>prev.close||last.high>prev.high);
    const shortReaction=shortFailure&&(last.close<prev.close||last.low<prev.low);
    const downContinuation=last.low<prev.low&&last.close<=prev.close&&prev.low<=prev2.low;
    const upContinuation=last.high>prev.high&&last.close>=prev.close&&prev.high>=prev2.high;
    if(dir==="SHORT"&&longReaction&&!downContinuation)return "LONG";
    if(dir==="LONG"&&shortReaction&&!upContinuation)return "SHORT";
    return null;
  }
  if(name.startsWith("SWING_FAILURE_RECLAIM")){
    // Two-stage, confirmed swing-failure reversal against the daily EMA8/21.
    // Stage 1: a 4H candle sweeps the prior 8-bar extreme but closes back inside.
    // Stage 2: within the next 3 closed candles, price closes through the failure
    // candle's opposite extreme. Trigger only on the first crossing (no repeats).
    const lookback=8, maxConfirm=3;
    const first=Math.max(lookback+1,c4.length-maxConfirm-1);
    for(let j=c4.length-1;j>=first;j--){
      const failure=c4[j], prior=c4.slice(j-lookback,j);
      const priorLow=Math.min(...prior.map(x=>x.low));
      const priorHigh=Math.max(...prior.map(x=>x.high));
      if(dir==="SHORT" && failure.low<priorLow && failure.close>priorLow && failure.close>failure.open){
        const age=c4.length-1-j;
        if(age>=1 && age<=maxConfirm && last.close>failure.high && prev.close<=failure.high) return "LONG";
      }
      if(dir==="LONG" && failure.high>priorHigh && failure.close<priorHigh && failure.close<failure.open){
        const age=c4.length-1-j;
        if(age>=1 && age<=maxConfirm && last.close<failure.low && prev.close>=failure.low) return "SHORT";
      }
    }
    return null;
  }
  if(name==="OCT04_TRENDLINE_REVERSAL"){
    const line=trendlineReversal(c4,dir);if(!line||!(line.price>0))return null;
    const dist=Math.abs(last.close-line.price)/last.close;
    if(dist>0.012)return null;
    // Original counter-trend trigger: K>80 and falling for SHORT against bullish daily;
    // K<20 and rising for LONG against bearish daily.
    if(dir==="LONG"&&st.k>80&&st.k<st.d)return "SHORT";
    if(dir==="SHORT"&&st.k<20&&st.k>st.d)return "LONG";
    return null;
  }
  return null;
}
function retPct(d,e,x){return(d==="LONG"?x-e:e-x)/e*100;}
function simulate(pair,c4,c15,variant,split){
  const trades=[];let pos=null,signals=0;
  const start=c4.findIndex((_,i)=>dailyBars(c4.slice(0,i+1)).length>=25);
  for(let i=Math.max(start,60);i<c4.length-1;i++){
    const bar=c4[i],hist=c4.slice(0,i+1),next=c4[i+1];let exited=false;
    if(pos){
      const stop=pos.direction==="LONG"?bar.low<=pos.stop:bar.high>=pos.stop;
      const target=pos.direction==="LONG"?bar.high>=pos.target:bar.low<=pos.target;
      if(stop||target){
        const reason=stop?"stop":"target",exit=stop?pos.stop:pos.target;
        trades.push({pair,variant,direction:pos.direction,entryTime:pos.entryTime,entry:pos.entry,exitTime:bar.timestamp+INTERVAL4H,exit,reason,grossPct:retPct(pos.direction,pos.entry,exit),oos:pos.entryTime>=split});
        pos=null;exited=true;
      }
    }
    if(pos||exited)continue;
    const direction=signalFor(variant,hist,c15.filter(x=>x.timestamp+INTERVAL15M<=bar.timestamp+INTERVAL4H));
    if(!direction)continue;signals++;
    const vol=atr(hist);if(!(vol>0))continue;
    const entry=next.open,stop=direction==="LONG"?entry-2*vol:entry+2*vol;
    const targetMultiple=(variant.endsWith("1_5R")?1.5:variant.endsWith("2R")?2:5);
    const target=direction==="LONG"?entry+targetMultiple*vol:entry-targetMultiple*vol;
    // Discard a gap-through setup rather than granting a fill beyond its risk geometry.
    if(direction==="LONG"?(entry<=stop||entry>=target):(entry>=stop||entry<=target))continue;
    pos={direction,entry,stop,target,entryTime:next.timestamp};
  }
  if(pos){const last=c4.at(-1);trades.push({pair,variant,direction:pos.direction,entryTime:pos.entryTime,entry:pos.entry,exitTime:last.timestamp,exit:last.close,reason:"end_of_data",grossPct:retPct(pos.direction,pos.entry,last.close),oos:pos.entryTime>=split});}
  return{trades,signals};
}
function metrics(ts){
  const r=ts.map(t=>t.grossPct-COST_BPS/100),w=r.filter(x=>x>0),l=r.filter(x=>x<0),gw=w.reduce((a,b)=>a+b,0),gl=-l.reduce((a,b)=>a+b,0);
  let eq=0,peak=0,dd=0;for(const x of r){eq+=x;peak=Math.max(peak,eq);dd=Math.max(dd,peak-eq);}
  return{trades:r.length,wins:w.length,losses:l.length,winRatePct:r.length?+(w.length/r.length*100).toFixed(2):null,expectancyPctPerTrade:r.length?+mean(r).toFixed(4):null,sumReturnPct:+r.reduce((a,b)=>a+b,0).toFixed(2),profitFactor:gl?+(gw/gl).toFixed(3):gw?"Infinity":null,maxDrawdownTradePct:+dd.toFixed(2),longTrades:ts.filter(t=>t.direction==="LONG").length,shortTrades:ts.filter(t=>t.direction==="SHORT").length};
}
async function appendArchive(url,file,tmp,rows){
  const zip=path.join(tmp,file),res=await fetch(url,{signal:AbortSignal.timeout(30000)});
  if(!res.ok)throw new Error("HTTP "+res.status);
  fs.writeFileSync(zip,Buffer.from(await res.arrayBuffer()));
  const csv=execFileSync("unzip",["-p",zip],{encoding:"utf8",maxBuffer:100*1024*1024});
  for(const line of csv.trim().split(/\r?\n/)){const v=line.split(",");if(v.length<6)continue;let t=Number(v[0]);if(!Number.isFinite(t))continue;if(t>1e14)t/=1000;rows.push({timestamp:t,open:+v[1],high:+v[2],low:+v[3],close:+v[4],volume:+v[5]});}
}
async function loadPair(symbol){
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),"cxrev-")),rows=[];
  for(const month of MONTHS){
    const file=symbol+"-15m-"+month+".zip",url="https://data.binance.vision/data/spot/monthly/klines/"+symbol+"/15m/"+file;
    try{await appendArchive(url,file,tmp,rows);}
    catch(e){
      console.log("MONTHLY_ARCHIVE_MISSING "+symbol+" "+month+": "+e.message);
      if(month==="2026-11"){
        for(let start=1;start<=30;start+=5){
          const batch=Array.from({length:Math.min(5,31-start)},(_,j)=>start+j);
          await Promise.all(batch.map(async day=>{
            const date="2026-11-"+String(day).padStart(2,"0"),dailyFile=symbol+"-15m-"+date+".zip";
            const dailyUrl="https://data.binance.vision/data/spot/daily/klines/"+symbol+"/15m/"+dailyFile;
            try{await appendArchive(dailyUrl,dailyFile,tmp,rows);}
            catch(err){console.log("DAILY_ARCHIVE_MISSING "+symbol+" "+date+": "+err.message);}
          }));
        }
      }
    }
  }
  fs.rmSync(tmp,{recursive:true,force:true});
  rows.sort((a,b)=>a.timestamp-b.timestamp);
  console.log("DATA "+symbol+": raw15m="+rows.length+" first="+(rows[0]?.timestamp??"—")+" last="+(rows.at(-1)?.timestamp??"—"));
  const dedup=rows.filter((x,i)=>i===0||x.timestamp!==rows[i-1].timestamp);
  const cutoff=Date.now()-2*INTERVAL15M;
  return dedup.filter(x=>x.timestamp+INTERVAL15M<=cutoff);
}

function combinedPortfolio(trades,variants){
  const candidates=trades.filter(t=>variants.includes(t.variant)&&t.oos)
    .sort((a,b)=>a.entryTime-b.entryTime||a.variant.localeCompare(b.variant)||a.pair.localeCompare(b.pair));
  const accepted=[],active=new Map(),events=[],openAtEnd=[];
  const SLOT_PCT=variants.length===1?25:12.5,MAX_POSITIONS_PER_SLEEVE=4,STARTING_EQUITY=100;
  for(const t of candidates){
    for(const [key,held] of active){if(held.exitTime<=t.entryTime)active.delete(key);}
    const sleeve=t.variant,key=sleeve+"|"+t.pair;
    const count=[...active.keys()].filter(k=>k.startsWith(sleeve+"|")).length;
    if(active.has(key)||count>=MAX_POSITIONS_PER_SLEEVE)continue;
    const netPct=t.grossPct-COST_BPS/100;
    const pnl=STARTING_EQUITY*SLOT_PCT/100*netPct/100;
    const acceptedTrade={...t,netPct,notionalPctOfStartingEquity:SLOT_PCT,pnlPctOfStartingEquity:pnl};
    accepted.push(acceptedTrade);active.set(key,acceptedTrade);
    if(t.reason==="end_of_data")openAtEnd.push(acceptedTrade);
    else events.push({time:t.exitTime,pnl,trade:acceptedTrade});
  }
  events.sort((a,b)=>a.time-b.time||a.trade.entryTime-b.trade.entryTime);
  let realisedEquity=STARTING_EQUITY,peak=STARTING_EQUITY,maxDd=0;
  for(const e of events){realisedEquity+=e.pnl;peak=Math.max(peak,realisedEquity);maxDd=Math.max(maxDd,peak-realisedEquity);}
  const unrealisedPnl=openAtEnd.reduce((a,t)=>a+t.pnlPctOfStartingEquity,0);
  const endingEquity=realisedEquity+unrealisedPnl;
  const closed=accepted.filter(t=>t.reason!=="end_of_data");
  const wins=closed.filter(t=>t.netPct>0),losses=closed.filter(t=>t.netPct<0);
  const grossWins=wins.reduce((a,t)=>a+t.pnlPctOfStartingEquity,0);
  const grossLoss=-losses.reduce((a,t)=>a+t.pnlPctOfStartingEquity,0);
  const byStrategy={};
  for(const v of variants){const ts=accepted.filter(t=>t.variant===v);byStrategy[v]={acceptedTrades:ts.length,openAtEnd:ts.filter(t=>t.reason==="end_of_data").length,netContributionPct:+ts.reduce((a,t)=>a+t.pnlPctOfStartingEquity,0).toFixed(2)};}
  return {
    strategies:variants,
    assumptions:{startingEquity:100,allocation:"50% of starting equity assigned to each of two sleeves",positionNotional:"12.5% of total starting equity per position",maxConcurrentPositionsPerSleeve:MAX_POSITIONS_PER_SLEEVE,onePositionPerPairPerSleeve:true,conflictPriority:"None; independent sleeves can hold the same pair simultaneously",capital:"Fixed initial notional, no compounding; maximum 50% gross exposure per sleeve"},
    closedTrades:closed.length,openPositionsAtEnd:openAtEnd.length,wins:wins.length,losses:losses.length,
    winRatePct:closed.length?+(wins.length/closed.length*100).toFixed(2):null,
    realisedEndingEquity:+realisedEquity.toFixed(2),unrealisedPnlPct:+unrealisedPnl.toFixed(2),
    netPortfolioReturnPct:+(endingEquity-STARTING_EQUITY).toFixed(2),endingEquity:+endingEquity.toFixed(2),
    profitFactor:grossLoss?+(grossWins/grossLoss).toFixed(3):grossWins?"Infinity":null,
    maxDrawdownRealisedPct:+maxDd.toFixed(2),
    averageNetTradePct:closed.length?+mean(closed.map(t=>t.netPct)).toFixed(4):null,
    rejectedOverlaps:candidates.length-accepted.length,byStrategy
  };
}
async function main(){
  const names=["V29_SIMPLE","MAY29_COUNTERTREND_TP1_1_5R","MAY29_COUNTERTREND_TP1_2R","V28_COUNTERTREND_TRENDLINE_STOCH_TP1_1_5R","V28_COUNTERTREND_TRENDLINE_STOCH_TP1_2R","SEP29_COUNTERTREND_TP1_1_5R","SEP29_COUNTERTREND_TP1_2R","SWING_FAILURE_RECLAIM_TP1_1_5R","SWING_FAILURE_RECLAIM_TP1_2R","OCT04_TRENDLINE_REVERSAL"],runs=[],coverage=[];
  for(const symbol of SYMBOLS){
    const m15=await loadPair(symbol),c4=aggregate(m15,INTERVAL4H);
    if(c4.length<300){console.log(`SKIP ${symbol}: only ${c4.length} complete 4H candles`);continue;}
    const warm=c4.findIndex((_,i)=>dailyBars(c4.slice(0,i+1)).length>=25);
    if(warm<0||c4.length-warm<80){console.log(`SKIP ${symbol}: insufficient warmup/history`);continue;}
    const split=COMMON_OOS_START;
    coverage.push({symbol,bars15m:m15.length,bars4h:c4.length,from:new Date(c4[0].timestamp).toISOString(),to:new Date(c4.at(-1).timestamp).toISOString(),oosFrom:new Date(split).toISOString()});
    for(const name of names){const r=simulate(symbol,c4,m15,name,split);runs.push(...r.trades);console.log(`REPLAYED ${symbol} ${name}: candidates=${r.signals} trades=${r.trades.length}`);}
  }
  if(coverage.length<5)throw new Error(`Only ${coverage.length} pairs with sufficient Binance spot history; need at least 5.`);
  const summary=names.map(name=>{
    const all=runs.filter(t=>t.variant===name),oos=all.filter(t=>t.oos);
    const closed=all.filter(t=>t.reason!=="end_of_data"),oosClosed=oos.filter(t=>t.reason!=="end_of_data");
    const open=all.filter(t=>t.reason==="end_of_data"),oosOpen=oos.filter(t=>t.reason==="end_of_data");
    return{
      strategy:name,
      full:metrics(closed),
      outOfSample:metrics(oosClosed),
      openAtEnd:{positions:open.length,markToMarket:metrics(open)},
      outOfSampleOpenAtEnd:{positions:oosOpen.length,markToMarket:metrics(oosOpen)},
      byDirection:{LONG:metrics(oosClosed.filter(t=>t.direction==="LONG")),SHORT:metrics(oosClosed.filter(t=>t.direction==="SHORT"))},
      perPair:coverage.map(p=>({pair:p.symbol,...metrics(oosClosed.filter(t=>t.pair===p.symbol&&t.variant===name))}))
    };
  });
  const portfolioComparisons=[
    combinedPortfolio(runs,["V29_SIMPLE"]),
    combinedPortfolio(runs,["V29_SIMPLE","MAY29_COUNTERTREND_TP1_1_5R"]),
    combinedPortfolio(runs,["V29_SIMPLE","MAY29_COUNTERTREND_TP1_2R"]),
    combinedPortfolio(runs,["V29_SIMPLE","V28_COUNTERTREND_TRENDLINE_STOCH_TP1_1_5R"]),
    combinedPortfolio(runs,["V29_SIMPLE","V28_COUNTERTREND_TRENDLINE_STOCH_TP1_2R"]),
    combinedPortfolio(runs,["V29_SIMPLE","SEP29_COUNTERTREND_TP1_1_5R"]),
    combinedPortfolio(runs,["V29_SIMPLE","SEP29_COUNTERTREND_TP1_2R"]),
    combinedPortfolio(runs,["V29_SIMPLE","SWING_FAILURE_RECLAIM_TP1_1_5R"]),
    combinedPortfolio(runs,["V29_SIMPLE","SWING_FAILURE_RECLAIM_TP1_2R"]),
    combinedPortfolio(runs,["V29_SIMPLE","OCT04_TRENDLINE_REVERSAL"])
  ];
  const report={generatedAt:new Date().toISOString(),dataSource:"Binance public spot monthly 15m klines, aggregated to UTC 4H; Aug-Nov 2026",methodology:{universe:coverage.map(x=>x.symbol),split:"Common out-of-sample window for every strategy and pair: 2026-11-01 through 2026-11-30 UTC",fill:"Next 4H candle open",commonExit:"V29: 2x 4H ATR stop / 5x ATR target. September: 2x ATR stop / TP1 sensitivity at 1.5x or 2x ATR; stop-first if both touched in same candle",cost:"20 bps round trip deducted from each completed trade",portfolio:"Single-strategy control uses 25% initial-equity positions and four slots. Dual portfolios split initial equity equally between independent sleeves, each with four slots and 12.5% total-equity notional per position; sleeves may hold the same pair simultaneously. Open positions are marked separately.",normalization:"Historical reversal entry rules compared with a common V29-style exit to isolate entry quality; not a reproduction of each old strategy's historical stop/target management",strategies:{V29_SIMPLE:"Completed UTC daily EMA8/21 direction + true 4H Stoch RSI K<20 for LONG / K>80 for SHORT",MAY29_COUNTERTREND_TP1_1_5R:"Historical May 29 countertrend: legacy 14-period RSI-derived K extreme plus 15m SMA8/21 recovery and ADX>=20; common 2x ATR stop / 1.5x ATR target",MAY29_COUNTERTREND_TP1_2R:"Same May 29 countertrend entry; 2x ATR stop / 2x ATR target",V28_COUNTERTREND_TRENDLINE_STOCH_TP1_1_5R:"Original V28-era REVERSAL_LONG/SHORT helper: opposing 4H pivot trendline fitted from last five confirmed pivots, within 1.2%, 4H StochRSI extreme cross, original exhaustion checks; normalized 2x ATR stop / 1.5x ATR target",V28_COUNTERTREND_TRENDLINE_STOCH_TP1_2R:"Same original V28 countertrend entry; 2x ATR stop / 2x ATR target",SEP29_COUNTERTREND_TP1_1_5R:"Sep 29 failure-to-extend + meaningful 4H close reaction against completed daily EMA8/21 direction; 2x ATR stop / 1.5x ATR TP1",SEP29_COUNTERTREND_TP1_2R:"Same countertrend September price-action entry; 2x ATR stop / 2x ATR TP1",SWING_FAILURE_RECLAIM_TP1_1_5R:"Against daily EMA8/21: sweep prior 8-bar extreme and close back inside, then within 3 bars close through failure candle opposite extreme; 2x ATR stop / 1.5x ATR target",SWING_FAILURE_RECLAIM_TP1_2R:"Same confirmed two-stage swing-failure/reclaim entry; 2x ATR stop / 2x ATR target",OCT04_TRENDLINE_REVERSAL:"Oct 4 countertrend reversal: opposing-sloped confirmed 4H pivot trendline, within 1.2%, plus true 4H Stoch RSI extreme turning against completed daily EMA8/21 direction"}},coverage,summary,portfolioComparisons,trades:runs};
  fs.mkdirSync("artifacts",{recursive:true});fs.writeFileSync("artifacts/reversal-strategy-comparison.json",JSON.stringify(report,null,2));
  console.log("REVERSAL_REPLAY_JSON_START");console.log(JSON.stringify(report,null,2));console.log("REVERSAL_REPLAY_JSON_END");
}
main().catch(e=>{console.error(e);process.exitCode=1;});
