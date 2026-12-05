#!/usr/bin/env node
/**
 * Read-only, symmetric Bullish/Bearish Reversal Watch historical evaluation.
 * Public Binance Vision 4H spot archives. No exchange credentials or orders.
 *
 * Fixed detector rules are evaluated candle-by-candle. Labels use future
 * excursions only for scoring and are never exposed to the detector.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import ts from "typescript";

const require = createRequire(import.meta.url);
require.extensions[".ts"] = (module, filename) => {
  const source = fs.readFileSync(filename, "utf8");
  const output = ts.transpileModule(source, {
    fileName: filename,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText;
  module._compile(output, filename);
};
const { evaluateDirectionalReversalWatch } = require("../lib/bullish-reversal-watch.ts");

const SYMBOLS = ["BTCUSDT","ETHUSDT","SOLUSDT","HYPEUSDT","DOGEUSDT","LINKUSDT","ZECUSDT","VIRTUALUSDT","NEARUSDT","SUIUSDT"];
const I4 = 4 * 60 * 60 * 1000, DAY = 24 * 60 * 60 * 1000, HORIZON = 42;
const FIRST_MONTH = "2021-01", LAST_MONTH = "2026-11";
const STAGES = ["REVERSAL_WATCH","EARLY_BOUNCE","STRUCTURE_CONFIRMATION","DAILY_TREND_CONFIRMED"];
const STAGE_RANK = Object.fromEntries(STAGES.map((s,i)=>[s,i+1]));
const mean = a => a.length ? a.reduce((x,y)=>x+y,0)/a.length : 0;
const median = a => { if(!a.length)return null; const x=[...a].sort((u,v)=>u-v);return x.length%2?x[(x.length-1)/2]:(x[x.length/2-1]+x[x.length/2])/2; };
const iso = t => new Date(t).toISOString();

function monthRange(first,last) {
  const out=[]; let [y,m]=first.split("-").map(Number); const [ey,em]=last.split("-").map(Number);
  while(y<ey||(y===ey&&m<=em)){out.push(`${y}-${String(m).padStart(2,"0")}`);m++;if(m===13){m=1;y++;}}
  return out;
}
async function pool(items,limit,fn) {
  let next=0;
  await Promise.all(Array.from({length:Math.min(limit,items.length)},async()=>{
    while(true){const i=next++;if(i>=items.length)return;await fn(items[i],i);}
  }));
}
async function parseArchive(url,tmp,filename) {
  const response=await fetch(url,{signal:AbortSignal.timeout(45000),headers:{"User-Agent":"CXSwitch-ReversalWatch-Research/1.0"}});
  if(response.status===404)return {missing:true,rows:0};
  if(!response.ok)throw new Error(`HTTP ${response.status} ${url}`);
  const zip=path.join(tmp,filename);
  fs.writeFileSync(zip,Buffer.from(await response.arrayBuffer()));
  const csv=execFileSync("unzip",["-p",zip],{encoding:"utf8",maxBuffer:80*1024*1024});
  let rows=0;
  for(const line of csv.trim().split(/\r?\n/)){
    const v=line.split(",");if(v.length<6)continue;
    let t=Number(v[0]);if(t>1e14)t/=1000;
    const c={timestamp:t,open:+v[1],high:+v[2],low:+v[3],close:+v[4],volume:+v[5]};
    if(!Number.isFinite(t)||![c.open,c.high,c.low,c.close,c.volume].every(Number.isFinite)||c.close<=0)continue;
    dataRows.push(c);rows++;
  }
  fs.rmSync(zip,{force:true});
  return {missing:false,rows};
}
let dataRows=[];
async function loadSymbol(symbol) {
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),"cx-reversal-watch-"));
  const months=monthRange(FIRST_MONTH,LAST_MONTH),monthStats=[];
  // Monthly archives are small at 4H granularity. Keep concurrency bounded.
  await pool(months,4,async month=>{
    const file=`${symbol}-4h-${month}.zip`;
    const url=`https://data.binance.vision/data/spot/monthly/klines/${symbol}/4h/${file}`;
    try{const r=await parseArchive(url,tmp,file);monthStats.push({month,...r});}
    catch(e){monthStats.push({month,error:String(e).slice(0,180)});}
  });
  // Add completed recent daily archives so the replay reaches the latest fully closed day.
  const recentDays=Array.from({length:4},(_,i)=>`2026-12-${String(i+1).padStart(2,"0")}`);
  await pool(recentDays,2,async date=>{
    const file=`${symbol}-4h-${date}.zip`;
    const url=`https://data.binance.vision/data/spot/daily/klines/${symbol}/4h/${file}`;
    try{const r=await parseArchive(url,tmp,file);monthStats.push({date,...r});}
    catch(e){monthStats.push({date,error:String(e).slice(0,180)});}
  });
  fs.rmSync(tmp,{recursive:true,force:true});
  const sorted=dataRows.sort((a,b)=>a.timestamp-b.timestamp),unique=[];
  for(const c of sorted)if(!unique.length||c.timestamp!==unique.at(-1).timestamp)unique.push(c);
  const now=Date.now(),closed=unique.filter(c=>c.timestamp+I4<=now);
  const first=closed[0]?.timestamp,last=closed.at(-1)?.timestamp;
  if(closed.length<150)throw new Error(`Only ${closed.length} closed 4H bars for ${symbol}; need at least 25 days of history`);
  const result={symbol,bars4h:closed.length,from:iso(first),to:iso(last),monthsAvailable:monthStats.filter(x=>!x.missing&&!x.error).length,monthsMissing:monthStats.filter(x=>x.missing).length,archiveErrors:monthStats.filter(x=>x.error).slice(0,5)};
  dataRows=[];
  return {candles:closed,coverage:result};
}
function dailyFrom4h(bars) {
  const map=new Map();
  for(const c of bars){const t=Math.floor(c.timestamp/DAY)*DAY;if(!map.has(t))map.set(t,[]);map.get(t).push(c);}
  return [...map.entries()].filter(([,v])=>v.length===6&&v.every((c,i)=>c.timestamp===v[0].timestamp+i*I4))
    .map(([timestamp,v])=>({timestamp,open:v[0].open,high:Math.max(...v.map(x=>x.high)),low:Math.min(...v.map(x=>x.low)),close:v.at(-1).close,volume:v.reduce((s,x)=>s+x.volume,0)}));
}
function rsiSeries(closes,p=14) {
  if(closes.length<p+1)return [];
  let gain=0,loss=0;
  for(let i=1;i<=p;i++){const d=closes[i]-closes[i-1];if(d>0)gain+=d;else loss-=d;}
  let ag=gain/p,al=loss/p;
  const out=[Math.round((al===0?100:100-100/(1+ag/al))*10)/10];
  for(let i=p+1;i<closes.length;i++){const d=closes[i]-closes[i-1];ag=(ag*(p-1)+Math.max(d,0))/p;al=(al*(p-1)+Math.max(-d,0))/p;out.push(Math.round((al===0?100:100-100/(1+ag/al))*10)/10);}
  return out;
}
function stochSeries(closes) {
  const r=rsiSeries(closes),raw=[];
  for(let i=13;i<r.length;i++){const w=r.slice(i-13,i+1),lo=Math.min(...w),hi=Math.max(...w);raw.push(hi===lo?50:(r[i]-lo)/(hi-lo)*100);}
  const k=[],d=[];
  for(let i=2;i<raw.length;i++)k.push(mean(raw.slice(i-2,i+1)));
  for(let i=2;i<k.length;i++)d.push(mean(k.slice(i-2,i+1)));
  const kFull=Array(closes.length).fill(null),dFull=Array(closes.length).fill(null);
  // RSI starts at close index 14; raw K at close index 27; smoothed K at 29; D at 31.
  for(let i=2;i<raw.length;i++){const closeIndex=29+i-2;kFull[closeIndex]=Math.round(k[i-2]*10)/10;}
  for(let i=2;i<k.length;i++){const closeIndex=31+i-2;dFull[closeIndex]=Math.round(d[i-2]*10)/10;}
  return {k:kFull,d:dFull};
}
function atrAt(bars,i,p=14) {
  const trs=[];
  for(let j=Math.max(1,i-p+1);j<=i;j++){const c=bars[j],prev=bars[j-1];trs.push(Math.max(c.high-c.low,Math.abs(c.high-prev.close),Math.abs(c.low-prev.close)));}
  return mean(trs);
}
function outcome(bars,index,direction,atr) {
  const end=Math.min(bars.length-1,index+HORIZON),entry=bars[index].close;
  if(index>=end||!(atr>0))return null;
  let mfe=0,mae=0,close1d=null,close3d=null,close7d=null;
  for(let j=index+1;j<=end;j++){
    const c=bars[j];
    mfe=Math.max(mfe,direction==="LONG"?(c.high-entry)/atr:(entry-c.low)/atr);
    mae=Math.max(mae,direction==="LONG"?(entry-c.low)/atr:(c.high-entry)/atr);
    if(j===index+6)close1d=(direction==="LONG"?(c.close-entry):(entry-c.close))/entry*100;
    if(j===index+18)close3d=(direction==="LONG"?(c.close-entry):(entry-c.close))/entry*100;
    if(j===index+42)close7d=(direction==="LONG"?(c.close-entry):(entry-c.close))/entry*100;
  }
  return {mfeAtr:+mfe.toFixed(3),maeAtr:+mae.toFixed(3),close1dPct:close1d===null?null:+close1d.toFixed(3),close3dPct:close3d===null?null:+close3d.toFixed(3),close7dPct:close7d===null?null:+close7d.toFixed(3),clean2RBefore1R:mfe>=2&&mae<=1};
}
function findActionablePivots(bars,direction) {
  const pivots=[];
  for(let i=2;i<bars.length-2-HORIZON;i++){
    const c=bars[i],pivot=direction==="LONG"
      ?c.low<bars[i-1].low&&c.low<bars[i-2].low&&c.low<bars[i+1].low&&c.low<bars[i+2].low
      :c.high>bars[i-1].high&&c.high>bars[i-2].high&&c.high>bars[i+1].high&&c.high>bars[i+2].high;
    if(!pivot)continue;
    const a=atrAt(bars,i);if(!(a>0))continue;
    const target=direction==="LONG"?c.low+2*a:c.high-2*a;
    const failure=direction==="LONG"?c.low-a:c.high+a;
    let targetIndex=null,failureIndex=null;
    for(let j=i+3;j<=i+HORIZON;j++){
      if(targetIndex===null&&(direction==="LONG"?bars[j].high>=target:bars[j].low<=target))targetIndex=j;
      if(failureIndex===null&&(direction==="LONG"?bars[j].low<=failure:bars[j].high>=failure))failureIndex=j;
      if(targetIndex!==null&&failureIndex!==null)break;
    }
    const actionable=targetIndex!==null&&(failureIndex===null||targetIndex<failureIndex);
    if(actionable)pivots.push({pivotIndex:i,confirmedIndex:i+2,pivotTimestamp:c.timestamp,direction,atr:a,targetIndex,failureIndex});
  }
  // Collapse duplicate nearby confirmed pivots into one local reversal episode.
  const dedup=[];
  for(const p of pivots){
    const last=dedup.at(-1);
    if(last&&p.pivotIndex-last.pivotIndex<12){
      const moreExtreme=direction==="LONG"?bars[p.pivotIndex].low<bars[last.pivotIndex].low:bars[p.pivotIndex].high>bars[last.pivotIndex].high;
      if(moreExtreme)dedup[dedup.length-1]=p;
    } else dedup.push(p);
  }
  return dedup;
}
function summarizeEvents(events,bars) {
  return Object.fromEntries(STAGES.map(stage=>{
    const xs=events.filter(x=>x.stage===stage&&x.outcome);
    const clean=xs.filter(x=>x.outcome.clean2RBefore1R);
    return [stage,{events:xs.length,cleanFollowThrough:clean.length,cleanRatePct:xs.length?+(clean.length/xs.length*100).toFixed(1):null,
      medianMfeAtr:median(xs.map(x=>x.outcome.mfeAtr)),medianMaeAtr:median(xs.map(x=>x.outcome.maeAtr)),
      avgClose3dPct:xs.length?+mean(xs.map(x=>x.outcome.close3dPct).filter(x=>x!==null)).toFixed(3):null}];
  }));
}
function evaluatePair(symbol,bars) {
  const daily=dailyFrom4h(bars),stoch=stochSeries(bars.map(x=>x.close));
  const perDirection={};
  for(const direction of ["LONG","SHORT"]){
    const events=[],dailyBiasAt=[];
    let highest=0,noSetupRun=0;
    const warm=50;
    for(let i=warm;i<bars.length-HORIZON;i++){
      const closeTime=bars[i].timestamp+I4;
      const completedDaily=daily.filter(d=>d.timestamp+DAY<=closeTime);
      if(completedDaily.length<22){dailyBiasAt[i]=null;continue;}
      const k=[],d=[];
      for(let j=0;j<=i;j++)if(Number.isFinite(stoch.k[j])&&Number.isFinite(stoch.d[j])){k.push(stoch.k[j]);d.push(stoch.d[j]);}
      const input={fourHour:bars.slice(Math.max(0,i-300),i+1),daily:completedDaily,stochK:k.slice(-8),stochD:d.slice(-8)};
      const res=evaluateDirectionalReversalWatch(input,direction);
      dailyBiasAt[i]=res.dailyBias;
      if(res.stage==="NO_SETUP"){
        noSetupRun++;
        if(noSetupRun>=3)highest=0;
        continue;
      }
      noSetupRun=0;
      const rank=STAGE_RANK[res.stage]||0;
      if(rank>highest){
        const a=atrAt(bars,i),ev={symbol,direction,stage:res.stage,score:res.score,index:i,timestamp:closeTime,
          close:bars[i].close,stochK:k.at(-1)??null,stochD:d.at(-1)??null,dailyBias:res.dailyBias,
          evidence:res.evidence,warnings:res.warnings,atr:a};
        ev.outcome=outcome(bars,i,direction,a);
        events.push(ev);highest=rank;
      }
    }
    const actionable=findActionablePivots(bars,direction);
    const caughtByStage=Object.fromEntries(STAGES.map(s=>[s,0]));
    const delaysByStage=Object.fromEntries(STAGES.map(s=>[s,[]]));
    const firstWatchEvents=events.filter(e=>e.stage==="REVERSAL_WATCH");
    for(const p of actionable){
      for(const stage of STAGES){
        const e=events.find(x=>x.stage===stage&&x.index>=p.confirmedIndex&&x.index<=p.confirmedIndex+HORIZON);
        if(e){caughtByStage[stage]++;delaysByStage[stage].push((e.index-p.pivotIndex)*4);}
      }
    }
    const baselineDelays=[];
    for(const p of actionable){
      let found=null;
      for(let i=p.confirmedIndex;i<Math.min(bars.length,p.confirmedIndex+HORIZON+1);i++){
        if(dailyBiasAt[i]===(direction==="LONG"?"BULLISH":"BEARISH")){found=i;break;}
      }
      if(found!==null)baselineDelays.push((found-p.pivotIndex)*4);
    }
    const outcomesByStage=summarizeEvents(events,bars);
    const successCount=actionable.length;
    // Strict one-to-one interval matching: every warning can receive credit
    // for at most one labelled turnaround, and each turnaround can receive
    // at most one warning for this stage. Greedy earliest-expiry matching.
    const oneToOneByStage=Object.fromEntries(STAGES.map(stage=>{
      const stageEvents=events.filter(e=>e.stage===stage).sort((a,b)=>a.index-b.index);
      const pivots=actionable.map(p=>({...p,used:false,match:null})).sort((a,b)=>(a.confirmedIndex+HORIZON)-(b.confirmedIndex+HORIZON));
      const delays=[];
      for(const e of stageEvents){
        const candidate=pivots.find(p=>!p.used&&e.index>=p.confirmedIndex&&e.index<=p.confirmedIndex+HORIZON);
        if(candidate){candidate.used=true;candidate.match=e;delays.push((e.index-candidate.pivotIndex)*4);}
      }
      const matched=delays.length;
      return [stage,{alerts:stageEvents.length,matchedTurnarounds:matched,
        recallPct:successCount?+(matched/successCount*100).toFixed(1):null,
        alertPrecisionPct:stageEvents.length?+(matched/stageEvents.length*100).toFixed(1):null,
        medianDelayHours:median(delays)}];
    }));
    perDirection[direction]={
      actionableTurnarounds:successCount,
      confirmedSwingPivots:findActionablePivots(bars,direction).length,
      eventsByStage:outcomesByStage,
      oneToOneByStage,
      turnaroundRecallWithin7d:Object.fromEntries(STAGES.map(s=>[s,{caught:caughtByStage[s],ratePct:successCount?+(caughtByStage[s]/successCount*100).toFixed(1):null,medianDelayHours:median(delaysByStage[s])}])),
      dailyEma8x21Baseline:{caught:baselineDelays.length,ratePct:successCount?+(baselineDelays.length/successCount*100).toFixed(1):null,medianDelayHours:median(baselineDelays)},
      eventSamples:firstWatchEvents.slice(0,3).map(e=>({time:iso(e.timestamp),close:e.close,stochK:e.stochK,outcome:e.outcome}))
    };
  }
  return {symbol,from:iso(bars[0].timestamp),to:iso(bars.at(-1).timestamp),bars4h:bars.length,perDirection};
}
async function main(){
  const coverage=[],results=[];
  for(const symbol of SYMBOLS){
    const loaded=await loadSymbol(symbol);
    coverage.push(loaded.coverage);
    console.log(`DATA ${symbol}: ${loaded.coverage.bars4h} closed 4H bars ${loaded.coverage.from} to ${loaded.coverage.to}`);
    results.push(evaluatePair(symbol,loaded.candles));
  }
  const aggregate={};
  for(const direction of ["LONG","SHORT"]){
    const allEvents=STAGES.map(stage=>{
      const rows=results.flatMap(p=>p.perDirection[direction].eventsByStage[stage]?[]:[]);
      return rows;
    });
    const turns=results.reduce((s,p)=>s+p.perDirection[direction].actionableTurnarounds,0);
    aggregate[direction]={actionableTurnarounds:turns,
      recall:Object.fromEntries(STAGES.map(stage=>{
        const caught=results.reduce((s,p)=>s+p.perDirection[direction].turnaroundRecallWithin7d[stage].caught,0);
        const delays=results.flatMap(p=>{const q=p.perDirection[direction].turnaroundRecallWithin7d[stage].medianDelayHours;return q===null?[]:[q];});
        return [stage,{caught,ratePct:turns?+(caught/turns*100).toFixed(1):null,medianPairDelayHours:median(delays)}];
      })),
      oneToOne:Object.fromEntries(STAGES.map(stage=>{
        const alerts=results.reduce((s,p)=>s+p.perDirection[direction].oneToOneByStage[stage].alerts,0);
        const matched=results.reduce((s,p)=>s+p.perDirection[direction].oneToOneByStage[stage].matchedTurnarounds,0);
        const delays=results.flatMap(p=>{const q=p.perDirection[direction].oneToOneByStage[stage].medianDelayHours;return q===null?[]:[q];});
        return [stage,{alerts,matchedTurnarounds:matched,recallPct:turns?+(matched/turns*100).toFixed(1):null,
          alertPrecisionPct:alerts?+(matched/alerts*100).toFixed(1):null,medianPairDelayHours:median(delays)}];
      })),
      baselineDailyEma:results.reduce((s,p)=>s+p.perDirection[direction].dailyEma8x21Baseline.caught,0)};
  }
  const report={generatedAt:new Date().toISOString(),dataSource:"Binance Vision public Spot 4H monthly/daily kline archives",
    methodology:{universe:SYMBOLS,window:"2021-01 through latest archived completed 4H candle (Dec 4 2026 where available; shorter samples for newer listings)",
      stageRules:"Fixed thresholds; recent K<=20/upturn for LONG, K>=80/downturn for SHORT; reclaim directional 4H EMA8; confirmed two-left/two-right pivots; daily EMA8/21 confirmation.",
      turnaroundLabel:"Confirmed 2+2 swing pivot followed within 7 days by a 2x pre-pivot 4H ATR favourable move before a 1x ATR adverse break of the pivot. Nearby pivots within 12 bars are deduplicated.",
      eventQuality:"For every first transition into a stage, measure next 7 days MFE and MAE from signal close; clean follow-through = MFE >= 2 ATR and MAE <= 1 ATR. Not a trade backtest.",
      timing:"Signal stages and daily EMA bias use only closed 4H candles and fully completed UTC daily bars. The 2+2 pivot label is only used for outcome scoring after the event.",
      limitations:"This evaluates detection timing/precision proxies, not executable fills, portfolio returns, order-book liquidity or live alert reliability. It uses spot OHLC only."},
    coverage,aggregate,perPair:results};
  fs.mkdirSync("artifacts",{recursive:true});
  fs.writeFileSync("artifacts/bullish-reversal-watch-replay.json",JSON.stringify(report,null,2));
  console.log("REVERSAL_WATCH_REPORT",JSON.stringify({coverage:coverage.map(x=>({symbol:x.symbol,bars4h:x.bars4h,from:x.from,to:x.to})),aggregate},null,2));
}
main().catch(e=>{console.error(e);process.exitCode=1;});
