#!/usr/bin/env node
/**
 * Research-only intraday downside continuation replay.
 * Daily SHORT macro + bearish 1H EMA8/21 -> 1H EMA8 or EMA21 rejection -> 5m execution.
 * Fixed stop above recent 5m swing high; 1.5R/2R targets; 1h/2h max hold.
 * 2025-01 through 2026-12-03. No production imports or changes.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {execFileSync} from "node:child_process";

const SYMBOLS=["BTCUSDT","ETHUSDT","SOLUSDT","HYPEUSDT","DOGEUSDT","LINKUSDT","ZECUSDT","VIRTUALUSDT","NEARUSDT","SUIUSDT"];
const MONTHS=[];
for(let y=2025;y<=2026;y++)for(let m=1;m<=12;m++){const x=y+"-"+String(m).padStart(2,"0");if(x<="2026-11")MONTHS.push(x);}
const DEC_DAYS=["2026-12-01","2026-12-02","2026-12-03"];
const I5=300000,I15=900000,I1=3600000,I4=14400000,DAY=86400000;
const NOV=Date.parse("2026-11-01T00:00:00Z"),DEC=Date.parse("2026-12-01T00:00:00Z");
const COSTS=[20,40];
const mean=a=>a.length?a.reduce((x,y)=>x+y,0)/a.length:0;
const ema=(a,p)=>{if(!a.length)return[];const k=2/(p+1),o=[a[0]];for(let i=1;i<a.length;i++)o.push(a[i]*k+o[i-1]*(1-k));return o;};
function rsiSeries(a,p=14){
 if(a.length<=p)return[];let g=0,l=0;
 for(let i=1;i<=p;i++){const d=a[i]-a[i-1];if(d>0)g+=d;else l-=d;}
 let ag=g/p,al=l/p,out=[al===0?100:100-100/(1+ag/al)];
 for(let i=p+1;i<a.length;i++){const d=a[i]-a[i-1];ag=(ag*(p-1)+Math.max(d,0))/p;al=(al*(p-1)+Math.max(-d,0))/p;out.push(al===0?100:100-100/(1+ag/al));}
 return out;
}
function stochKSeries(a){
 const r=rsiSeries(a),raw=[];
 for(let i=13;i<r.length;i++){const w=r.slice(i-13,i+1),lo=Math.min(...w),hi=Math.max(...w);raw.push(hi===lo?50:(r[i]-lo)/(hi-lo)*100);}
 const k=[];for(let i=2;i<raw.length;i++)k.push(mean(raw.slice(i-2,i+1)));return k;
}
function atr(b,p=14){
 const tr=[];for(let i=Math.max(1,b.length-p);i<b.length;i++){const x=b[i],q=b[i-1];tr.push(Math.max(x.high-x.low,Math.abs(x.high-q.close),Math.abs(x.low-q.close)));}return mean(tr);
}
function pack(g,t){
 return{timestamp:t,open:g[0].open,high:Math.max(...g.map(x=>x.high)),low:Math.min(...g.map(x=>x.low)),close:g.at(-1).close,volume:g.reduce((s,x)=>s+x.volume,0)};
}
function aggregate(b,interval){
 const out=[],n=interval/I5;let g=[],start=null;
 for(const x of b){const t=Math.floor(x.timestamp/interval)*interval;if(start!==null&&t!==start){if(g.length===n)out.push(pack(g,start));g=[];}if(start!==t)start=t;g.push(x);}
 if(g.length===n)out.push(pack(g,start));return out;
}
function dailyFrom4h(b){
 const m=new Map();for(const x of b){const t=Math.floor(x.timestamp/DAY)*DAY;if(!m.has(t))m.set(t,[]);m.get(t).push(x);}
 return[...m.entries()].filter(([,v])=>v.length===6).map(([t,v])=>pack(v,t));
}
function macroAt(d,time){
 const v=d.filter(x=>x.timestamp+DAY<=time);if(v.length<25)return null;
 const c=v.map(x=>x.close),a=ema(c,8).at(-1),b=ema(c,21).at(-1);return a>b?"LONG":a<b?"SHORT":null;
}
function buildRejectionEvents(h1,daily,emaKind){
 const events=[],closes=h1.map(x=>x.close),e8=ema(closes,8),e21=ema(closes,21);
 for(let i=40;i<h1.length;i++){
  const b=h1[i],closeTime=b.timestamp+I1;
  if(macroAt(daily,closeTime)!=="SHORT"||!(e8[i]<e21[i]))continue;
  const level=emaKind===8?e8[i]:e21[i];
  const vol=atr(h1.slice(i-14,i+1),14);if(!(vol>0))continue;
  const volBase=mean(h1.slice(i-20,i).map(x=>x.volume));
  const volumeRatio=volBase>0?b.volume/volBase:0;
  const touched=b.high>=level-0.10*vol;
  const rejected=b.close<level-0.05*vol;
  const closePosition=(b.close-b.low)/Math.max(1e-12,b.high-b.low);
  if(!touched||!rejected||closePosition>0.55||volumeRatio<1.0)continue;
  events.push({setupTime:closeTime,level,breakLow:b.low,breakHigh:b.high,atr15:vol,volumeRatio,lookback:emaKind});
 }
 return events;
}
function pct(dir,e,x){return(dir==="LONG"?x-e:e-x)/e*100;}
function metrics(t){
 const r=t.map(x=>x.netPct),risk=t.map(x=>Math.abs(x.entry-x.stop)/x.entry*100),rm=t.map((x,i)=>risk[i]>0?x.netPct/risk[i]:0);
 const w=rm.filter(x=>x>0),l=rm.filter(x=>x<0),gw=w.reduce((a,b)=>a+b,0),gl=-l.reduce((a,b)=>a+b,0);
 return{trades:t.length,wins:w.length,losses:l.length,winRatePct:t.length?+(w.length/t.length*100).toFixed(2):null,expectancyPct:t.length?+mean(r).toFixed(4):null,expectancyR:t.length?+mean(rm).toFixed(4):null,pfR:gl?+(gw/gl).toFixed(3):gw?"Infinity":null,netR:+rm.reduce((a,b)=>a+b,0).toFixed(3),avgRiskPct:+mean(risk).toFixed(3),targets:t.filter(x=>x.reason==="TARGET").length,stops:t.filter(x=>x.reason==="STOP").length,times:t.filter(x=>x.reason==="TIME").length,avgDelayMin:+mean(t.map(x=>x.delayMin)).toFixed(1),avgHoldMin:+mean(t.map(x=>x.holdMin)).toFixed(1)};
}
function runContinuation(pair,bars,events,q){
 const out=[];let active=null,armed=null,ei=0,retestSeen=false;
 const closes=bars.map(x=>x.close),e8=ema(closes,8);
 for(let i=200;i<bars.length-1;i++){
  const b=bars[i],barClose=b.timestamp+I5;
  if(active){
   const sl=b.high>=active.stop,tp=b.low<=active.target;
   let reason=null,exit=null;
   if(sl||tp){reason=sl?"STOP":"TARGET";exit=sl?active.stop:active.target;}
   else if(i-active.entryIndex+1>=q.holdBars){reason="TIME";exit=b.close;}
   if(reason){const gross=pct("SHORT",active.entry,exit),net=gross-q.costBps/100;out.push({...active,exitTime:barClose,exit,reason,grossPct:gross,netPct:net,holdMin:(barClose-active.entryTime)/60000});active=null;}
  }
  if(active)continue;
  if(!armed&&ei<events.length&&events[ei].setupTime<=b.timestamp){
   armed={...events[ei],expires:events[ei].setupTime+q.entryWindowBars*I5};ei++;retestSeen=false;
  }
  while(armed&&ei<events.length&&events[ei].setupTime<=b.timestamp)ei++; // do not re-arm over an existing setup
  if(!armed)continue;
  if(b.timestamp>=armed.expires){armed=null;retestSeen=false;continue;}
  if(b.timestamp<armed.setupTime||i<30)continue;
  const prev3=bars.slice(i-3,i),break3=prev3.length===3&&b.close<Math.min(...prev3.map(x=>x.low));
  const prev6=bars.slice(i-6,i),break6=prev6.length===6&&b.close<Math.min(...prev6.map(x=>x.low));
  const vol5=atr(bars.slice(i-14,i+1),14);if(!(vol5>0))continue;
  if(q.trigger==="RETEST_FAIL"&&b.high>=armed.level-0.25*armed.atr15)retestSeen=true;
  const emaCross=i>0&&bars[i-1].close>=e8[i-1]&&b.close<e8[i]&&e8[i]<e8[i-1];
  const trigger=q.trigger==="BREAK3"?break3:q.trigger==="BREAK6"?break6:q.trigger==="RETEST_FAIL"?(retestSeen&&break3&&b.close<armed.level):emaCross;
  if(!trigger)continue;
  const recent=bars.slice(Math.max(0,i-6),i);
  const swingHigh=Math.max(armed.breakHigh,...recent.map(x=>x.high));
  const entry=bars[i+1].open,stop=swingHigh+0.15*vol5,risk=stop-entry;
  if(!(stop>entry)||risk<0.5*vol5||risk>3*vol5){armed=null;retestSeen=false;continue;}
  const target=entry-q.targetR*risk;
  active={pair,setup:"DAILY_SHORT_1H_EMA_REJECTION",trigger:q.trigger,lookback:q.lookback,targetR:q.targetR,holdBars:q.holdBars,dir:"SHORT",macro:"SHORT",level:armed.level,breakLow:armed.breakLow,breakHigh:armed.breakHigh,volumeRatio:armed.volumeRatio,setupTime:armed.setupTime,entryTime:bars[i+1].timestamp,entryIndex:i+1,entry,stop,target,riskATR:risk/vol5,delayMin:(bars[i+1].timestamp-armed.setupTime)/60000};
  armed=null;retestSeen=false;
 }
 if(active){const b=bars.at(-1),gross=pct("SHORT",active.entry,b.close);out.push({...active,exitTime:b.timestamp+I5,exit:b.close,reason:"END",grossPct:gross,netPct:gross-q.costBps/100,holdMin:(b.timestamp+I5-active.entryTime)/60000});}
 return out;
}
function runV29(pair,h4,daily,costBps){
 const out=[],ks=stochKSeries(h4.map(x=>x.close));let active=null;
 for(let i=30;i<h4.length-1;i++){
  const b=h4[i],closeTime=b.timestamp+I4;
  if(active){
   const sl=active.dir==="LONG"?b.low<=active.stop:b.high>=active.stop;
   const tp=active.dir==="LONG"?b.high>=active.target:b.low<=active.target;
   if(sl||tp){const exit=sl?active.stop:active.target,reason=sl?"STOP":"TARGET",gross=pct(active.dir,active.entry,exit);out.push({...active,exitTime:closeTime,exit,reason,grossPct:gross,netPct:gross-costBps/100,holdMin:(closeTime-active.entryTime)/60000});active=null;}
  }
  if(active)continue;
  const dir=macroAt(daily,closeTime),k=ks[i-29],ready=dir==="LONG"?k<20:dir==="SHORT"?k>80:false;
  if(!dir||!ready)continue;
  const v=atr(h4.slice(0,i+1),14),entry=h4[i+1].open;if(!(v>0))continue;
  active={pair,dir,entryTime:h4[i+1].timestamp,entry,stop:dir==="LONG"?entry-2*v:entry+2*v,target:dir==="LONG"?entry+5*v:entry-5*v};
 }
 if(active){const b=h4.at(-1),gross=pct(active.dir,active.entry,b.close);out.push({...active,exitTime:b.timestamp+I4,exit:b.close,reason:"END",grossPct:gross,netPct:gross-costBps/100,holdMin:(b.timestamp+I4-active.entryTime)/60000});}
 return out;
}
async function append(url,file,tmp,rows){
 const zip=path.join(tmp,file),res=await fetch(url,{signal:AbortSignal.timeout(45000)});
 if(!res.ok)throw new Error("HTTP "+res.status);
 fs.writeFileSync(zip,Buffer.from(await res.arrayBuffer()));
 const csv=execFileSync("unzip",["-p",zip],{encoding:"utf8",maxBuffer:160*1024*1024});
 for(const line of csv.trim().split(/\r?\n/)){
  const v=line.split(",");if(v.length<6)continue;
  const t0=Number(v[0]),t=t0>1e14?t0/1000:t0;
  if(Number.isFinite(t))rows.push({timestamp:t,open:+v[1],high:+v[2],low:+v[3],close:+v[4],volume:+v[5]});
 }
}
async function load(symbol){
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),"breakdown-short-")),rows=[],monthlyCounts=new Map();
 for(const month of MONTHS){
  const file=symbol+"-5m-"+month+".zip",url="https://data.binance.vision/data/spot/monthly/klines/"+symbol+"/5m/"+file;
  try{await append(url,file,tmp,rows);}catch(e){console.log("MONTH_MISSING "+symbol+" "+month+" "+e.message);}
 }
 const novPresent=rows.some(x=>new Date(x.timestamp).toISOString().slice(0,7)==="2026-11");
 if(!novPresent){
  for(let start=1;start<=30;start+=5){
   const days=Array.from({length:Math.min(5,31-start)},(_,j)=>start+j);
   await Promise.all(days.map(async day=>{
    const date="2026-11-"+String(day).padStart(2,"0"),f=symbol+"-5m-"+date+".zip",u="https://data.binance.vision/data/spot/daily/klines/"+symbol+"/5m/"+f;
    try{await append(u,f,tmp,rows);}catch(e){console.log("NOV_DAY_MISSING "+symbol+" "+date+" "+e.message);}
   }));
  }
 }
 for(const date of DEC_DAYS){
  const f=symbol+"-5m-"+date+".zip",u="https://data.binance.vision/data/spot/daily/klines/"+symbol+"/5m/"+f;
  try{await append(u,f,tmp,rows);}catch(e){console.log("DEC_DAY_MISSING "+symbol+" "+date+" "+e.message);}
 }
 fs.rmSync(tmp,{recursive:true,force:true});
 rows.sort((a,b)=>a.timestamp-b.timestamp);
 const dedup=rows.filter((x,i)=>i===0||x.timestamp!==rows[i-1].timestamp);
 const usable=dedup.filter(x=>x.timestamp+I5<=Date.now()-2*I5);
 for(const x of usable){const k=new Date(x.timestamp).toISOString().slice(0,7);monthlyCounts.set(k,(monthlyCounts.get(k)||0)+1);}
 const months=[...monthlyCounts.keys()].sort(),first=months[0];
 for(const m of MONTHS.filter(x=>x>first&&x<="2026-10"))if((monthlyCounts.get(m)||0)<3000)throw new Error("Missing monthly coverage "+symbol+" "+m);
 const dayCount=d=>usable.filter(x=>new Date(x.timestamp).toISOString().slice(0,10)===d).length;
 const novDays=Array.from({length:30},(_,i)=>"2026-11-"+String(i+1).padStart(2,"0")).filter(d=>dayCount(d)>=250).length;
 const decDays=DEC_DAYS.filter(d=>dayCount(d)>=250).length;
 if(novDays<29||decDays<2||usable.length<10000)throw new Error("Insufficient data "+symbol+" bars="+usable.length+" Nov="+novDays+"/30 Dec="+decDays+"/3");
 console.log("COVERAGE "+symbol+" 5m="+usable.length+" "+months[0]+".."+months.at(-1)+" Nov="+novDays+"/30 Dec="+decDays+"/3");
 return usable;
}
function monthly(t){
 const m=new Map();for(const x of t){const k=new Date(x.entryTime).toISOString().slice(0,7);if(!m.has(k))m.set(k,[]);m.get(k).push(x);}
 return Object.fromEntries([...m.entries()].sort().map(([k,v])=>[k,metrics(v.filter(x=>x.reason!=="END"))]));
}
function quarter(t){
 const m=new Map();for(const x of t){const d=new Date(x.entryTime),k=d.getUTCFullYear()+"Q"+(Math.floor(d.getUTCMonth()/3)+1);if(!m.has(k))m.set(k,[]);m.get(k).push(x);}
 return Object.fromEntries([...m.entries()].sort().map(([k,v])=>[k,metrics(v.filter(x=>x.reason!=="END"))]));
}
async function main(){
 const configs=[];
 for(const lookback of [8,21])
  for(const trigger of ["BREAK3","BREAK6","RETEST_FAIL","EMA8_CROSS_DOWN"])
   for(const targetR of [1.5,2])
    for(const holdBars of [12,24])
     for(const costBps of COSTS)
      configs.push({lookback,trigger,targetR,holdBars,entryWindowBars:12,costBps,volumeRatioMin:1.0,setup:"1H_EMA_REJECTION"});
 const all=new Map(configs.map(q=>[JSON.stringify(q),[]]));
 const v29=new Map(COSTS.map(c=>[c,[]])),coverage=[];
 for(const pair of SYMBOLS){
  const bars=await load(pair),m15=aggregate(bars,I15),h1=aggregate(bars,I1),h4=aggregate(bars,I4),daily=dailyFrom4h(h4);
  if(m15.length<2000||h4.length<200)throw new Error("Insufficient derived history "+pair);
  coverage.push({pair,bars5m:bars.length,bars15m:m15.length,bars1h:h1.length,bars4h:h4.length,from:new Date(bars[0].timestamp).toISOString(),to:new Date(bars.at(-1).timestamp).toISOString()});
  const setups=new Map([8,21].map(k=>[k,buildRejectionEvents(h1,daily,k)]));
  console.log("SETUPS "+pair+" EMA8reject="+setups.get(8).length+" EMA21reject="+setups.get(21).length);
  for(const cost of COSTS)v29.get(cost).push(...runV29(pair,h4,daily,cost));
  for(const q of configs){
   const ev=setups.get(q.lookback);
   const trades=runContinuation(pair,bars,ev,q);
   all.get(JSON.stringify(q)).push(...trades.map(x=>({...x,period:x.entryTime>=DEC?"DEC":x.entryTime>=NOV?"NOV":x.entryTime>=Date.parse("2026-01-01T00:00:00Z")?"2026JAN_OCT":"2025"})));
  }
 }
 if(coverage.length!==SYMBOLS.length)throw new Error("Incomplete universe "+coverage.length);
 const base={};
 for(const cost of COSTS){const t=v29.get(cost),closed=t.filter(x=>x.reason!=="END");base[cost]={full:metrics(closed),byQuarter:quarter(closed),byMonth:monthly(closed)};}
 const summary=configs.map(q=>{
  const t=all.get(JSON.stringify(q)),closed=t.filter(x=>x.reason!=="END");
  const pre=closed.filter(x=>x.entryTime<NOV),nov=closed.filter(x=>x.entryTime>=NOV&&x.entryTime<DEC),dec=closed.filter(x=>x.entryTime>=DEC);
  return{...q,full:metrics(closed),preNov:metrics(pre),nov:metrics(nov),dec:metrics(dec),byQuarter:quarter(closed),byMonth:monthly(closed),byPair:Object.fromEntries(SYMBOLS.map(s=>[s,metrics(closed.filter(x=>x.pair===s))]))};
 });
 const report={generatedAt:new Date().toISOString(),dataSource:"Binance Vision spot 5m klines from 2025-01 to 2026-12-03; 15m/4h bars aggregated from same source.",coverage,methodology:{
  macro:"Only completed UTC daily EMA8/21 SHORT. Daily direction is fixed from closed daily candles; no use of future daily data. Require completed 1H EMA8 below EMA21.",
  setup:"On completed 1H candle with EMA8<EMA21, price high reaches within 0.10x 1H ATR of EMA8 or EMA21, then the candle closes at least 0.05x ATR back below that EMA; close must be in lower 55% of range and volume >= previous 20 hourly candles average.",
  entry:"Within 60 minutes after the 1H EMA rejection closes, execute next 5m open after BREAK3/BREAK6 (close below previous 3/6 5m lows), RETEST_FAIL (price revisits within 0.25x 1H ATR of the rejected EMA then breaks previous 3 lows), or EMA8_CROSS_DOWN (5m close crosses below falling 5m EMA8).",
  risk:"Short stop above the greater of the 1H rejection wick high and the previous 6 completed 5m highs, plus 0.15x 5m ATR(14). Reject initial risk below 0.5x or above 3x 5m ATR. Targets 1.5R/2R; max hold 1h/2h. Stop-first if stop and target hit in same 5m candle.",
  costs:"20/40 basis points round-trip, deducted from P&L. R expectancy divides net percent return by initial price risk.",
  v29:"Matched replay from same data aggregated to 4H using completed daily EMA8/21 and closed 4H Stoch RSI K <20 long or >80 short, next 4H open, 2x ATR stop, 5x ATR target.",
  limitations:"Spot OHLCV only. Fixed costs, no funding or order-book data, no portfolio sizing/correlation, no slippage beyond fixed costs. Stop-first convention conservative."
 },v29:base,summary,trades:Object.fromEntries(configs.map(q=>[JSON.stringify(q),all.get(JSON.stringify(q))]))};
 fs.mkdirSync("artifacts",{recursive:true});
 fs.writeFileSync("artifacts/one-hour-ema-rejection-short.json",JSON.stringify(report,null,2));
 const compact={generatedAt:report.generatedAt,coverage,v29:base,topFull:summary.filter(x=>x.costBps===20).sort((a,b)=>b.full.expectancyR-a.full.expectancyR).slice(0,12),topNov:summary.filter(x=>x.costBps===20).sort((a,b)=>b.nov.expectancyR-a.nov.expectancyR).slice(0,12)};
 fs.writeFileSync("artifacts/one-hour-ema-rejection-short-summary.json",JSON.stringify(compact,null,2));
 console.log("SUMMARY "+JSON.stringify(compact));
}
main().catch(e=>{console.error(e);process.exitCode=1;});
