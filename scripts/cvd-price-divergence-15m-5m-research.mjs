#!/usr/bin/env node
/**
 * Fixed-parameter long-only RSI-divergence validation.
 * Extends history from 2025-01 to 2026-12-03 to test whether the 2026 result generalises.
 * No optimisation grid, no short side, no production imports.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {execFileSync} from "node:child_process";

const SYMBOLS=["BTCUSDT","ETHUSDT","SOLUSDT","HYPEUSDT","DOGEUSDT","LINKUSDT","ZECUSDT","VIRTUALUSDT","NEARUSDT","SUIUSDT"];
const MONTHS=["2025-01","2025-02","2025-03","2025-04","2025-05","2025-06","2025-07","2025-08","2025-09","2025-10","2025-11","2025-12","2026-01","2026-02","2026-03","2026-04","2026-05","2026-06","2026-07","2026-08","2026-09","2026-10","2026-11"];
const DEC_DAYS=["2026-12-01","2026-12-02","2026-12-03"];
const I5=300000,I15=900000,I4=14400000,DAY=86400000;
const COSTS=[20,40];
const CONFIG={lookback:96,divergencePoints:4,volumeRatioMin:1.25,trigger:"BOS3",targetR:2,holdBars:24,entryWindowBars:6};
const mean=a=>a.length?a.reduce((x,y)=>x+y,0)/a.length:0;
const ema=(a,p)=>{if(!a.length)return[];const k=2/(p+1),o=[a[0]];for(let i=1;i<a.length;i++)o.push(a[i]*k+o[i-1]*(1-k));return o;};
function rsiSeries(a,p=14){if(a.length<=p)return[];let g=0,l=0;for(let i=1;i<=p;i++){const d=a[i]-a[i-1];if(d>0)g+=d;else l-=d;}let ag=g/p,al=l/p,o=[Math.round((al===0?100:100-100/(1+ag/al))*10)/10];for(let i=p+1;i<a.length;i++){const d=a[i]-a[i-1];ag=(ag*(p-1)+Math.max(d,0))/p;al=(al*(p-1)+Math.max(-d,0))/p;o.push(Math.round((al===0?100:100-100/(1+ag/al))*10)/10);}return o;}
function stochKSeries(a){const r=rsiSeries(a),raw=[];for(let i=13;i<r.length;i++){const w=r.slice(i-13,i+1),lo=Math.min(...w),hi=Math.max(...w);raw.push(hi===lo?50:(r[i]-lo)/(hi-lo)*100);}const k=[];for(let i=2;i<raw.length;i++)k.push(Math.round(mean(raw.slice(i-2,i+1))*10)/10);return k;}
function atr(b,p=14){const tr=[];for(let i=Math.max(1,b.length-p);i<b.length;i++){const x=b[i],q=b[i-1];tr.push(Math.max(x.high-x.low,Math.abs(x.high-q.close),Math.abs(x.low-q.close)));}return mean(tr);}
function pack(g,t){return{timestamp:t,open:g[0].open,high:Math.max(...g.map(x=>x.high)),low:Math.min(...g.map(x=>x.low)),close:g.at(-1).close,volume:g.reduce((s,x)=>s+x.volume,0),takerBuyBaseVolume:g.reduce((s,x)=>s+(x.takerBuyBaseVolume??0),0)};}
function aggregate(b,interval){const out=[],n=interval/I5;let g=[],start=null;for(const x of b){const t=Math.floor(x.timestamp/interval)*interval;if(start!==null&&t!==start){if(g.length===n)out.push(pack(g,start));g=[];}if(start!==t)start=t;g.push(x);}if(g.length===n)out.push(pack(g,start));return out;}
function dailyFrom4h(b){const m=new Map();for(const x of b){const t=Math.floor(x.timestamp/DAY)*DAY;if(!m.has(t))m.set(t,[]);m.get(t).push(x);}return[...m.entries()].filter(([,v])=>v.length===6).map(([t,v])=>pack(v,t));}
function macroAt(d,time){const v=d.filter(x=>x.timestamp+DAY<=time);if(v.length<25)return null;const c=v.map(x=>x.close),a=ema(c,8).at(-1),b=ema(c,21).at(-1);return a>b?"LONG":a<b?"SHORT":null;}
function pivotLow(b,i){const v=b[i].low;for(let k=1;k<=2;k++)if(v>=b[i-k].low||v>=b[i+k].low)return false;return true;}
function deltaRatio(bars,end,windowBars){
 const start=Math.max(0,end-windowBars+1),w=bars.slice(start,end+1);
 const total=w.reduce((s,x)=>s+x.volume,0),buy=w.reduce((s,x)=>s+(x.takerBuyBaseVolume??0),0);
 return total>0?(2*buy-total)/total:0;
}
function buildLongEvents(m15,daily){
 const lows=[],events=[],rsi=rsiSeries(m15.map(x=>x.close));
 for(let p=2;p<m15.length-2;p++){
  const confirmIndex=p+2,confirmTime=m15[confirmIndex].timestamp+I15,macro=macroAt(daily,confirmTime);
  if(macro!=="SHORT")continue;
  const prior=[...lows].reverse().find(x=>p-x.index>=4&&p-x.index<=CONFIG.lookback);
  const volBase=mean(m15.slice(Math.max(0,p-20),p).map(x=>x.volume));
  const volumeRatio=volBase>0?m15[p].volume/volBase:0;
  // ATR(14) needs only the final 14 true ranges (15 candles), not the full history.
  const av=atr(m15.slice(Math.max(0,p-14),p+1),14);if(!(av>0))continue;
  const cvd6h=deltaRatio(m15,p,24),cvd24h=deltaRatio(m15,p,96);
  const rv=rsi[p-14];
  // No RSI divergence gate: the setup is a lower confirmed price low in a daily bear trend.
  // CVD is then tested as the independent order-flow divergence/confirmation.
  if(prior&&pivotLow(m15,p)&&m15[p].low<prior.price-0.05*av&&volumeRatio>=CONFIG.volumeRatioMin){
   events.push({setupTime:confirmTime,dir:"LONG",macro:"SHORT",pivotIndex:p,extreme:m15[p].low,previousPivot:prior.price,rsiCurrent:rv,rsiPrevious:prior.rsi,volumeRatio,cvd6h,prevCvd6h:prior.cvd6h,cvd24h,prevCvd24h:prior.cvd24h});
  }
  if(pivotLow(m15,p))lows.push({index:p,price:m15[p].low,rsi:rv,cvd6h,cvd24h});
  while(lows.length&&p-lows[0].index>CONFIG.lookback)lows.shift();
 }
 return events.sort((a,b)=>a.setupTime-b.setupTime);
}
function runLong(pair,bars,events,costBps){
 const out=[];let active=null,armed=null,ei=0;const e8=ema(bars.map(x=>x.close),8);
 for(let i=200;i<bars.length-1;i++){
  const b=bars[i];
  if(active){
   const sl=b.low<=active.stop,tp=b.high>=active.target;let reason=null,exit=null;
   if(sl||tp){reason=sl?"STOP":"TARGET";exit=sl?active.stop:active.target;}
   else if(i-active.entryIndex+1>=CONFIG.holdBars){reason="TIME";exit=b.close;}
   if(reason){const gross=(exit-active.entry)/active.entry*100,net=gross-costBps/100;out.push({...active,exitTime:b.timestamp+I5,exit,reason,grossPct:gross,netPct:net,holdMin:(b.timestamp+I5-active.entryTime)/60000});active=null;}
  }
  if(active)continue;
  while(ei<events.length&&events[ei].setupTime<b.timestamp)ei++;
  if(ei<events.length&&events[ei].setupTime===b.timestamp){const ev=events[ei];armed={...ev,expires:ev.setupTime+CONFIG.entryWindowBars*I5};ei++;}
  if(!armed)continue;
  if(b.timestamp>=armed.expires){armed=null;continue;}
  if(b.timestamp<armed.setupTime||i<30)continue;
  const prior=bars.slice(i-3,i),breakout=b.close>Math.max(...prior.map(x=>x.high));
  if(!breakout)continue;
  const vol=atr(bars.slice(0,i+1),14);if(!(vol>0)){armed=null;continue;}
  const entry=bars[i+1].open,stop=armed.extreme-0.15*vol,risk=entry-stop;
  if(stop>=entry||risk<0.5*vol||risk>3*vol){armed=null;continue;}
  const target=entry+CONFIG.targetR*risk;
  active={pair,setup:"PRICE_CVD_DIVERGENCE_15M_LONG",dir:"LONG",macro:"SHORT",pivotIndex:armed.pivotIndex,extreme:armed.extreme,previousPivot:armed.previousPivot,rsiCurrent:armed.rsiCurrent,rsiPrevious:armed.rsiPrevious,volumeRatio:armed.volumeRatio,setupTime:armed.setupTime,entryTime:bars[i+1].timestamp,entryIndex:i+1,entry,stop,target,riskATR:risk/vol,delayMin:(bars[i+1].timestamp-armed.setupTime)/60000};
  armed=null;
 }
 if(active){const b=bars.at(-1),gross=(b.close-active.entry)/active.entry*100;out.push({...active,exitTime:b.timestamp+I5,exit:b.close,reason:"END",grossPct:gross,netPct:gross-costBps/100,holdMin:(b.timestamp+I5-active.entryTime)/60000});}
 return out;
}
function runV29(pair,h4,daily,costBps){
 const out=[],ks=stochKSeries(h4.map(x=>x.close));let active=null;
 for(let i=30;i<h4.length-1;i++){
  const b=h4[i],closeTime=b.timestamp+I4;
  if(active){const sl=active.dir==="LONG"?b.low<=active.stop:b.high>=active.stop,tp=active.dir==="LONG"?b.high>=active.target:b.low<=active.target;if(sl||tp){const exit=sl?active.stop:active.target,reason=sl?"STOP":"TARGET",gross=(active.dir==="LONG"?exit-active.entry:active.entry-exit)/active.entry*100;out.push({...active,exitTime:closeTime,exit,reason,grossPct:gross,netPct:gross-costBps/100,holdMin:(closeTime-active.entryTime)/60000});active=null;}}
  if(active)continue;
  const dir=macroAt(daily,closeTime),k=ks[i-29],ready=dir==="LONG"?k<20:dir==="SHORT"?k>80:false;if(!dir||!ready)continue;
  const v=atr(h4.slice(0,i+1),14),entry=h4[i+1].open;if(!(v>0))continue;
  active={pair,dir,entryTime:h4[i+1].timestamp,entry,stop:dir==="LONG"?entry-2*v:entry+2*v,target:dir==="LONG"?entry+5*v:entry-5*v};
 }
 if(active){const b=h4.at(-1),gross=(active.dir==="LONG"?b.close-active.entry:active.entry-b.close)/active.entry*100;out.push({...active,exitTime:b.timestamp+I4,exit:b.close,reason:"END",grossPct:gross,netPct:gross-costBps/100,holdMin:(b.timestamp+I4-active.entryTime)/60000});}
 return out;
}
async function append(url,file,tmp,rows){
 const zip=path.join(tmp,file),res=await fetch(url,{signal:AbortSignal.timeout(45000)});
 if(!res.ok)throw new Error("HTTP "+res.status);
 fs.writeFileSync(zip,Buffer.from(await res.arrayBuffer()));
 const csv=execFileSync("unzip",["-p",zip],{encoding:"utf8",maxBuffer:160*1024*1024});
 for(const line of csv.trim().split(/\r?\n/)){const v=line.split(",");if(v.length<10)continue;const t0=Number(v[0]),t=t0>1e14?t0/1000:t0;if(Number.isFinite(t))rows.push({timestamp:t,open:+v[1],high:+v[2],low:+v[3],close:+v[4],volume:+v[5],takerBuyBaseVolume:Number(v[9])||0});}
}
async function load(symbol){
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),"rsi-long-walkforward-")),rows=[],monthlyCounts=new Map();
 for(const month of MONTHS){
  const file=symbol+"-5m-"+month+".zip",url="https://data.binance.vision/data/spot/monthly/klines/"+symbol+"/5m/"+file;
  try{await append(url,file,tmp,rows);}catch(e){console.log("MONTH_MISSING "+symbol+" "+month+" "+e.message);}
 }
 // November 2026 monthly archive is often unavailable; recover from daily archives.
 const novPresent=rows.some(x=>new Date(x.timestamp).toISOString().slice(0,7)==="2026-11");
 if(!novPresent){
  for(let start=1;start<=30;start+=5){
   const days=Array.from({length:Math.min(5,31-start)},(_,j)=>start+j);
   await Promise.all(days.map(async day=>{const date="2026-11-"+String(day).padStart(2,"0"),f=symbol+"-5m-"+date+".zip",u="https://data.binance.vision/data/spot/daily/klines/"+symbol+"/5m/"+f;try{await append(u,f,tmp,rows);}catch(e){console.log("NOV_DAY_MISSING "+symbol+" "+date+" "+e.message);}}));
  }
 }
 for(const date of DEC_DAYS){const f=symbol+"-5m-"+date+".zip",u="https://data.binance.vision/data/spot/daily/klines/"+symbol+"/5m/"+f;try{await append(u,f,tmp,rows);}catch(e){console.log("DEC_DAY_MISSING "+symbol+" "+date+" "+e.message);}}
 fs.rmSync(tmp,{recursive:true,force:true});
 rows.sort((a,b)=>a.timestamp-b.timestamp);const dedup=rows.filter((x,i)=>i===0||x.timestamp!==rows[i-1].timestamp),usable=dedup.filter(x=>x.timestamp+I5<=Date.now()-2*I5);
 for(const x of usable){const k=new Date(x.timestamp).toISOString().slice(0,7);monthlyCounts.set(k,(monthlyCounts.get(k)||0)+1);}
 const activeMonths=[...monthlyCounts.keys()].sort(),first=activeMonths[0];
 for(const m of MONTHS.filter(x=>x>first&&x<="2026-10")){
  if((monthlyCounts.get(m)||0)<3000)throw new Error("Missing monthly coverage "+symbol+" "+m+" bars="+(monthlyCounts.get(m)||0));
 }
 const novDays=Array.from({length:30},(_,i)=>"2026-11-"+String(i+1).padStart(2,"0")).filter(d=>usable.filter(x=>new Date(x.timestamp).toISOString().slice(0,10)===d).length>=250).length;
 const decDays=DEC_DAYS.filter(d=>usable.filter(x=>new Date(x.timestamp).toISOString().slice(0,10)===d).length>=250).length;
 if(novDays<29||decDays<2||monthlyCounts.size<3)throw new Error("Insufficient data "+symbol+" bars="+usable.length+" months="+monthlyCounts.size+" Nov="+novDays+"/30 Dec="+decDays+"/3");
 console.log("COVERAGE "+symbol+" bars5m="+usable.length+" months="+activeMonths[0]+".."+activeMonths.at(-1)+" novDays="+novDays+"/30 decDays="+decDays+"/3");
 return usable;
}
function metrics(t){
 const r=t.map(x=>x.netPct),risk=t.map(x=>Math.abs(x.entry-x.stop)/x.entry*100),rm=t.map((x,i)=>risk[i]>0?x.netPct/risk[i]:0),w=rm.filter(x=>x>0),l=rm.filter(x=>x<0),gw=w.reduce((a,b)=>a+b,0),gl=-l.reduce((a,b)=>a+b,0);
 return{trades:t.length,wins:w.length,losses:l.length,winRatePct:t.length?+(w.length/t.length*100).toFixed(2):null,expectancyPct:t.length?+mean(r).toFixed(4):null,expectancyR:t.length?+mean(rm).toFixed(4):null,pfR:gl?+(gw/gl).toFixed(3):gw?"Infinity":null,netR:+rm.reduce((a,b)=>a+b,0).toFixed(3),avgRiskPct:+mean(risk).toFixed(3),targets:t.filter(x=>x.reason==="TARGET").length,stops:t.filter(x=>x.reason==="STOP").length,times:t.filter(x=>x.reason==="TIME").length,avgDelayMin:+mean(t.map(x=>x.delayMin)).toFixed(1),avgHoldMin:+mean(t.map(x=>x.holdMin)).toFixed(1)};
}
const monthKey=t=>new Date(t).toISOString().slice(0,7);
function monthly(t){const m=new Map();for(const x of t){const k=monthKey(x.entryTime);if(!m.has(k))m.set(k,[]);m.get(k).push(x);}return Object.fromEntries([...m.entries()].sort().map(([k,v])=>[k,metrics(v.filter(x=>x.reason!=="END"))]));}
function quarter(t){const m=new Map();for(const x of t){const d=new Date(x.entryTime),k=d.getUTCFullYear()+"Q"+(Math.floor(d.getUTCMonth()/3)+1);if(!m.has(k))m.set(k,[]);m.get(k).push(x);}return Object.fromEntries([...m.entries()].sort().map(([k,v])=>[k,metrics(v.filter(x=>x.reason!=="END"))]));}
async function main(){
 const variants=["ALL","CVD6H_RISING","CVD24H_RISING","CVD6H_POSITIVE","CVD6H_RISING_POSITIVE"];
 const candidate=new Map(variants.flatMap(v=>COSTS.map(cost=>[v+":"+cost,[]]))),v29=new Map(COSTS.map(c=>[c,[]])),coverage=[];
 for(const symbol of SYMBOLS){
  const bars=await load(symbol),m15=aggregate(bars,I15),h4=aggregate(bars,I4),daily=dailyFrom4h(h4);
  if(m15.length<2000||h4.length<200)throw new Error("Insufficient derived candles for "+symbol+" 15m="+m15.length+" 4h="+h4.length);
  const buyVolumeCoverage=bars.filter(x=>x.takerBuyBaseVolume>0).length/bars.length;
  if(buyVolumeCoverage<0.90)throw new Error("Taker-buy volume field missing for "+symbol+" coverage="+buyVolumeCoverage);
  coverage.push({pair:symbol,bars5m:bars.length,bars15m:m15.length,bars4h:h4.length,takerBuyVolumeCoveragePct:+(buyVolumeCoverage*100).toFixed(2),from:new Date(bars[0].timestamp).toISOString(),to:new Date(bars.at(-1).timestamp).toISOString()});
  const events=buildLongEvents(m15,daily);
  const eventSets={
   ALL:events,
   CVD6H_RISING:events.filter(x=>x.prevCvd6h!==undefined&&x.cvd6h>x.prevCvd6h+0.05),
   CVD24H_RISING:events.filter(x=>x.prevCvd24h!==undefined&&x.cvd24h>x.prevCvd24h+0.05),
   CVD6H_POSITIVE:events.filter(x=>x.cvd6h>0),
   CVD6H_RISING_POSITIVE:events.filter(x=>x.prevCvd6h!==undefined&&x.cvd6h>x.prevCvd6h+0.05&&x.cvd6h>0)
  };
  console.log("SETUPS "+symbol+" "+Object.entries(eventSets).map(([k,v])=>k+"="+v.length).join(" "));
  for(const cost of COSTS){
   for(const variant of variants)candidate.get(variant+":"+cost).push(...runLong(symbol,bars,eventSets[variant],cost).map(x=>({...x,cvdFilter:variant,oosPeriod:new Date(x.entryTime).getUTCFullYear()>=2026?"2026":"2025"})));
   v29.get(cost).push(...runV29(symbol,h4,daily,cost));
  }
 }
 if(coverage.length!==SYMBOLS.length)throw new Error("Incomplete universe "+coverage.length+"/"+SYMBOLS.length);
 const result={generatedAt:new Date().toISOString(),config:CONFIG,filters:{ALL:"No CVD filter.",CVD6H_RISING:"Rolling 6h spot taker-buy delta ratio at the current price pivot exceeds the previous pivot's rolling 6h delta ratio by at least 5 percentage points.",CVD24H_RISING:"Rolling 24h spot taker-buy delta ratio at the current price pivot exceeds the previous pivot's rolling 24h delta ratio by at least 5 percentage points.",CVD6H_POSITIVE:"Rolling 6h spot taker-buy delta ratio is positive at the current price pivot.",CVD6H_RISING_POSITIVE:"Rolling 6h taker-buy delta ratio is positive and has improved at least 5 percentage points vs the prior pivot."},dataSource:"Binance Vision spot 5m klines 2025-01 through 2026-11, daily fallback for Nov2026, Dec1-3 2026; 15m/4h bars aggregated from the same source. Taker-buy base volume uses Binance kline column 9.",coverage,methodology:{candidate:"Standalone lower-low setup: completed daily EMA8/21 must be SHORT; confirmed 2-left/2-right 15m pivot low undercuts prior confirmed pivot by >=0.05x 15m ATR(14), pivots 4-96 bars apart; pivot volume >=1.25x previous 20 bars. RSI is recorded but is not a gate.",cvd:"Taker-buy base volume is used as aggressor-buy proxy. Net delta = 2*takerBuyBaseVolume - totalBaseVolume. Rolling delta ratio = summed net delta / summed total base volume over the preceding 6h (24x15m bars) or 24h (96x15m bars). Filters compare that ratio at the current pivot with the prior pivot or require it positive.",entry:"After confirmed pivot, within 30 minutes a 5m candle must close above the highs of its prior three completed 5m candles; enter next 5m open.",risk:"0.15x 5m ATR below divergence low; reject risk <0.5x or >3x ATR. 2R target; 2h max hold; stop-first if both levels touch in same 5m candle.",costs:"20/40 bps round trip; R expectancy and PF use net return divided by initial price risk.",V29:"Matched spot replay on same candles aggregated to 4H: completed daily EMA8/21, Stoch RSI K directional extreme, next 4H open, 2x 4H ATR stop, 5x target.",limitations:"Spot taker-buy volume is an order-flow proxy, not full exchange-wide CVD or order book. Backtest uses OHLCV and fixed costs; no funding, order book, real fills, portfolio sizing or slippage beyond costs."},candidate:{},v29:{}};
 for(const cost of COSTS){
  const vt=v29.get(cost).filter(x=>x.reason!=="END");
  result.v29[String(cost)]={full:metrics(vt),byQuarter:quarter(vt),byMonth:monthly(vt),byPair:Object.fromEntries(SYMBOLS.map(s=>[s,metrics(vt.filter(x=>x.pair===s))]))};
  for(const variant of variants){
   const ct=candidate.get(variant+":"+cost).filter(x=>x.reason!=="END");
   const groups={"2025":ct.filter(x=>new Date(x.entryTime).getUTCFullYear()===2025),"2026JanOct":ct.filter(x=>x.entryTime<Date.parse("2026-11-01T00:00:00Z")&&new Date(x.entryTime).getUTCFullYear()===2026),"2026Nov":ct.filter(x=>x.entryTime>=Date.parse("2026-11-01T00:00:00Z")&&x.entryTime<Date.parse("2026-12-01T00:00:00Z")),"2026Dec1to3":ct.filter(x=>x.entryTime>=Date.parse("2026-12-01T00:00:00Z"))};
   result.candidate[variant]??={};
   result.candidate[variant][String(cost)]={full:metrics(ct),periods:Object.fromEntries(Object.entries(groups).map(([k,v])=>[k,metrics(v)])),byQuarter:quarter(ct),byMonth:monthly(ct),byPair:Object.fromEntries(SYMBOLS.map(s=>[s,metrics(ct.filter(x=>x.pair===s))])),trades:candidate.get(variant+":"+cost)};
   const overlaps=ct.filter(x=>vt.some(v=>v.pair===x.pair&&v.dir==="SHORT"&&Math.max(x.entryTime,v.entryTime)<Math.min(x.exitTime,v.exitTime)));
   result.candidate[variant][String(cost)].overlapWithV29Short={overlap:metrics(overlaps),overlapCount:overlaps.length};
  }
 }
 fs.mkdirSync("artifacts",{recursive:true});
 fs.writeFileSync("artifacts/cvd-price-divergence-research.json",JSON.stringify(result,null,2));
 const compact={generatedAt:result.generatedAt,config:CONFIG,filters:result.filters,coverage,candidate:Object.fromEntries(variants.map(v=>[v,Object.fromEntries(COSTS.map(cost=>{const x=result.candidate[v][String(cost)];return[String(cost),{full:x.full,periods:x.periods,byQuarter:x.byQuarter,byPair:x.byPair,overlapWithV29Short:x.overlapWithV29Short}]}))])),v29:Object.fromEntries(COSTS.map(cost=>[String(cost),{full:result.v29[String(cost)].full,byQuarter:result.v29[String(cost)].byQuarter}]))};
 fs.writeFileSync("artifacts/cvd-price-divergence-summary.json",JSON.stringify(compact,null,2));
 console.log("SUMMARY "+JSON.stringify(compact));
}
main().catch(e=>{console.error(e);process.exitCode=1;});
