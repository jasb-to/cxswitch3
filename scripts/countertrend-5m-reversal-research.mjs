#!/usr/bin/env node
/**
 * Research-only countertrend reversal comparison for a V29 companion sleeve.
 * 4H setup + 5m confirmation; fixed short holding windows; Binance spot archives.
 * No production imports or side effects.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

const SYMBOLS=["BTCUSDT","ETHUSDT","SOLUSDT","HYPEUSDT","DOGEUSDT","LINKUSDT","ZECUSDT","VIRTUALUSDT","NEARUSDT","SUIUSDT"];
const MONTHS=["2026-08","2026-09","2026-10","2026-11"];
const I5=300000,I4=14400000,DAY=86400000,OOS=Date.parse("2026-11-01T00:00:00Z");
const mean=a=>a.length?a.reduce((x,y)=>x+y,0)/a.length:0;
const ema=(a,p)=>{if(!a.length)return[];const k=2/(p+1),o=[a[0]];for(let i=1;i<a.length;i++)o.push(a[i]*k+o[i-1]*(1-k));return o;};
function rsiSeries(a,p=14){
 if(a.length<=p)return[];
 let g=0,l=0;for(let i=1;i<=p;i++){const d=a[i]-a[i-1];if(d>0)g+=d;else l-=d;}
 let ag=g/p,al=l/p,out=[Math.round((al===0?100:100-100/(1+ag/al))*10)/10];
 for(let i=p+1;i<a.length;i++){const d=a[i]-a[i-1];ag=(ag*(p-1)+Math.max(d,0))/p;al=(al*(p-1)+Math.max(-d,0))/p;out.push(Math.round((al===0?100:100-100/(1+ag/al))*10)/10);}
 return out;
}
function stochKSeries(a){
 const r=rsiSeries(a),raw=[];
 for(let i=13;i<r.length;i++){const w=r.slice(i-13,i+1),lo=Math.min(...w),hi=Math.max(...w);raw.push(hi===lo?50:(r[i]-lo)/(hi-lo)*100);}
 const k=[];for(let i=2;i<raw.length;i++)k.push(Math.round(mean(raw.slice(i-2,i+1))*10)/10);
 return k;
}
function atr(bars,p=14){
 const tr=[];for(let i=Math.max(1,bars.length-p);i<bars.length;i++){const x=bars[i],q=bars[i-1];tr.push(Math.max(x.high-x.low,Math.abs(x.high-q.close),Math.abs(x.low-q.close)));}
 return mean(tr);
}
function aggregate(bars,interval){
 const out=[];let group=[],start=null;
 for(const b of bars){const t=Math.floor(b.timestamp/interval)*interval;if(start!==null&&t!==start){if(group.length===interval/I5)out.push({timestamp:start,open:group[0].open,high:Math.max(...group.map(x=>x.high)),low:Math.min(...group.map(x=>x.low)),close:group.at(-1).close,volume:group.reduce((s,x)=>s+x.volume,0)});group=[];}if(start!==t)start=t;group.push(b);}
 if(group.length===interval/I5)out.push({timestamp:start,open:group[0].open,high:Math.max(...group.map(x=>x.high)),low:Math.min(...group.map(x=>x.low)),close:group.at(-1).close,volume:group.reduce((s,x)=>s+x.volume,0)});
 return out;
}
function dailyFrom4h(bars){
 const map=new Map();for(const b of bars){const k=Math.floor(b.timestamp/DAY)*DAY;if(!map.has(k))map.set(k,[]);map.get(k).push(b);}
 return [...map.entries()].filter(([,v])=>v.length===6).map(([timestamp,v])=>({timestamp,open:v[0].open,high:Math.max(...v.map(x=>x.high)),low:Math.min(...v.map(x=>x.low)),close:v.at(-1).close,volume:v.reduce((s,x)=>s+x.volume,0)}));
}
function macroAt(daily,closeTime){
 const d=daily.filter(x=>x.timestamp+DAY<=closeTime);
 if(d.length<25)return null;
 const c=d.map(x=>x.close),a=ema(c,8).at(-1),b=ema(c,21).at(-1);
 return a>b?"LONG":a<b?"SHORT":null;
}
function fastDailyDirection(d){
 if(d.length<25)return null;
 const closes=d.map(x=>x.close),e5=ema(closes,5),e13=ema(closes,13),price=closes.at(-1),prevE5=e5.at(-2);
 return e5.at(-1)>e13.at(-1)&&price>e5.at(-1)&&e5.at(-1)>prevE5?"LONG":
        e5.at(-1)<e13.at(-1)&&price<e5.at(-1)&&e5.at(-1)<prevE5?"SHORT":null;
}
function fastBiasFlipAt(daily,closeTime){
 const d=daily.filter(x=>x.timestamp+DAY<=closeTime);
 if(d.length<26)return null;
 const slow=macroAt(daily,closeTime),fast=fastDailyDirection(d),previousFast=fastDailyDirection(d.slice(0,-1));
 const flip=!!fast&&!!previousFast&&fast!==previousFast&&fast!==slow;
 return{slow,fast,previousFast,flip,dayClose:d.at(-1).timestamp+DAY};
}
function bollinger(closes,n=20){
 if(closes.length<n)return null;const w=closes.slice(-n),m=mean(w),sd=Math.sqrt(mean(w.map(x=>(x-m)**2)));
 return{mid:m,upper:m+2*sd,lower:m-2*sd};
}
function setupsFor(c4,i,daily){
 const b=c4[i],closeTime=b.timestamp+I4,macro=macroAt(daily,closeTime);
 if(!macro||i<25)return [];
 const prior=c4.slice(i-8,i),closes=c4.slice(0,i+1).map(x=>x.close),ks=stochKSeries(closes);
 const k=ks.at(-1),prevK=ks.at(-2),reversal=macro==="SHORT"?"LONG":"SHORT",hits=[];
 const fast=fastBiasFlipAt(daily,closeTime);
 if(fast?.flip&&fast.fast!==macro&&closeTime<=fast.dayClose+DAY){
   const range=Math.max(1e-12,b.high-b.low);
   if(fast.fast==="LONG"){
     const hh=Math.max(...c4.slice(i-6,i).map(x=>x.high));
     if(b.close>hh&&c4[i-1].close<=hh&&b.close>=b.low+range*0.60)hits.push("FAST_BIAS_FLIP");
   }else{
     const ll=Math.min(...c4.slice(i-6,i).map(x=>x.low));
     if(b.close<ll&&c4[i-1].close>=ll&&b.close<=b.high-range*0.60)hits.push("FAST_BIAS_FLIP");
   }
 }
 if(reversal==="LONG"){
   const lo=Math.min(...prior.map(x=>x.low)),range=Math.max(1e-12,b.high-b.low);
   const sweep=b.low<lo&&b.close>lo&&b.close>=b.low+range*0.55;
   const stoch=Number.isFinite(k)&&Number.isFinite(prevK)&&k<20&&k>prevK;
   const bb=bollinger(closes.slice(0,-1));
   const band=!!bb&&b.low<bb.lower&&b.close>bb.lower;
   if(sweep)hits.push("SWEEP");
   if(stoch)hits.push("STOCH_TURN");
   if(band)hits.push("BB_RECLAIM");
 } else {
   const hi=Math.max(...prior.map(x=>x.high)),range=Math.max(1e-12,b.high-b.low);
   const sweep=b.high>hi&&b.close<hi&&b.close<=b.high-range*0.55;
   const stoch=Number.isFinite(k)&&Number.isFinite(prevK)&&k>80&&k<prevK;
   const bb=bollinger(closes.slice(0,-1));
   const band=!!bb&&b.high>bb.upper&&b.close<bb.upper;
   if(sweep)hits.push("SWEEP");
   if(stoch)hits.push("STOCH_TURN");
   if(band)hits.push("BB_RECLAIM");
 }
 return hits;
}
function setupDirection(c4,i,daily,setup){
 const closeTime=c4[i].timestamp+I4,macro=macroAt(daily,closeTime);
 if(setup==="FAST_BIAS_FLIP")return fastBiasFlipAt(daily,closeTime)?.fast??null;
 return macro?macro==="SHORT"?"LONG":"SHORT":null;
}
function pct(dir,e,x){return(dir==="LONG"?x-e:e-x)/e*100;}
function metrics(t){
 const r=t.map(x=>x.netPct),wins=r.filter(x=>x>0),losses=r.filter(x=>x<0),gw=wins.reduce((a,b)=>a+b,0),gl=-losses.reduce((a,b)=>a+b,0);
 const riskPct=t.map(x=>Math.abs(x.entry-x.stop)/x.entry*100),rMultiples=t.map((x,i)=>riskPct[i]>0?x.netPct/riskPct[i]:0);
 const rw=rMultiples.filter(x=>x>0),rl=rMultiples.filter(x=>x<0),grw=rw.reduce((a,b)=>a+b,0),grl=-rl.reduce((a,b)=>a+b,0);
 return{trades:r.length,wins:wins.length,losses:losses.length,winRatePct:r.length?+(wins.length/r.length*100).toFixed(2):null,expectancyPct:r.length?+mean(r).toFixed(4):null,profitFactor:gl?+(gw/gl).toFixed(3):gw?"Infinity":null,netSumPct:+r.reduce((a,b)=>a+b,0).toFixed(3),avgRiskPct:+mean(riskPct).toFixed(3),expectancyR:r.length?+mean(rMultiples).toFixed(4):null,profitFactorR:grl?+(grw/grl).toFixed(3):grw?"Infinity":null,netSumR:+rMultiples.reduce((a,b)=>a+b,0).toFixed(3),targets:t.filter(x=>x.reason==="TARGET").length,stops:t.filter(x=>x.reason==="STOP").length,timeExits:t.filter(x=>x.reason==="TIME").length,avgEntryDelayMin:+mean(t.map(x=>x.entryDelayMinutes)).toFixed(1),avgHoldMin:+mean(t.map(x=>x.holdMinutes)).toFixed(1)};
}
function periodMetrics(t){
 const periods={AUG:t.filter(x=>new Date(x.entryTime).getUTCMonth()===7),SEP:t.filter(x=>new Date(x.entryTime).getUTCMonth()===8),OCT:t.filter(x=>new Date(x.entryTime).getUTCMonth()===9),NOV:t.filter(x=>new Date(x.entryTime).getUTCMonth()===10)};
 return Object.fromEntries(Object.entries(periods).map(([k,v])=>[k,metrics(v)]));
}
function trigger(mode,bars,i,dir,ema8){
 if(mode==="BOS_3"){const prior=bars.slice(i-3,i);return dir==="LONG"?bars[i].close>Math.max(...prior.map(x=>x.high)):bars[i].close<Math.min(...prior.map(x=>x.low));}
 if(mode==="EMA8_RECLAIM"){const cl=bars[i].close,prev=bars[i-1].close,e=ema8[i],ep=ema8[i-1];return dir==="LONG"?(prev<=ep&&cl>e&&e>ep):(prev>=ep&&cl<e&&e<ep);}
 return false;
}
function runCounter(pair,bars,c4,daily,setup,mode,targetR,holdBars){
 const trades=[];let active=null,armed=null,lastSetup=-1,c4idx=0;
 const ema8=ema(bars.map(x=>x.close),8),maxDelay=12;
 for(let i=100;i<bars.length-1;i++){
   const bar=bars[i];
   while(c4idx<c4.length&&c4[c4idx].timestamp+I4<=bar.timestamp)c4idx++;
   if(active){
     const stop=active.dir==="LONG"?bar.low<=active.stop:bar.high>=active.stop;
     const target=active.dir==="LONG"?bar.high>=active.target:bar.low<=active.target;
     let reason=null,exit=null;
     if(stop||target){reason=stop?"STOP":"TARGET";exit=stop?active.stop:active.target;}
     else if(i-active.entryIndex+1>=holdBars){reason="TIME";exit=bar.close;}
     if(reason){const raw=pct(active.dir,active.entry,exit);trades.push({...active,exitTime:bar.timestamp+I5,exit,reason,grossPct:raw,holdMinutes:(bar.timestamp+I5-active.entryTime)/60000});active=null;}
   }
   if(active)continue;
   const closedIndex=c4idx-1;
   if(closedIndex>=25&&closedIndex!==lastSetup){
     lastSetup=closedIndex;
     const candidates=setupsFor(c4,closedIndex,daily);
     if(candidates.includes(setup)){
       const dir=setupDirection(c4,closedIndex,daily,setup);
       const closeTime=c4[closedIndex].timestamp+I4;
       armed={dir,setupTime:closeTime,expires:closeTime+60*60000,setupBar:closedIndex};
     }
   }
   if(!armed)continue;
   if(bar.timestamp>=armed.expires){armed=null;continue;}
   if(bar.timestamp<armed.setupTime||i<20||!trigger(mode,bars,i,armed.dir,ema8))continue;
   const vol=atr(bars.slice(0,i+1),14);if(!(vol>0)){armed=null;continue;}
   const recent=bars.slice(Math.max(0,i-11),i+1),swing=armed.dir==="LONG"?Math.min(...recent.map(x=>x.low)):Math.max(...recent.map(x=>x.high));
   const buffer=0.15*vol,entry=bars[i+1].open,stop=armed.dir==="LONG"?swing-buffer:swing+buffer,risk=Math.abs(entry-stop);
   if((armed.dir==="LONG"&&stop>=entry)||(armed.dir==="SHORT"&&stop<=entry)||risk<0.5*vol||risk>3*vol){armed=null;continue;}
   const target=armed.dir==="LONG"?entry+targetR*risk:entry-targetR*risk;
   active={pair,setup,mode,targetR,holdBars,dir:armed.dir,setupTime:armed.setupTime,entryTime:bars[i+1].timestamp,entryIndex:i+1,entry,stop,target,riskATR:risk/vol,entryDelayMinutes:(bars[i+1].timestamp-armed.setupTime)/60000};
   armed=null;
 }
 if(active){const b=bars.at(-1),raw=pct(active.dir,active.entry,b.close);trades.push({...active,exitTime:b.timestamp+I5,exit:b.close,reason:"END",grossPct:raw,holdMinutes:(b.timestamp+I5-active.entryTime)/60000});}
 return trades;
}
function runV29(pair,c4,daily,costBps){
 const trades=[];let active=null;
 const closes=c4.map(x=>x.close),ks=stochKSeries(closes);
 for(let i=30;i<c4.length-1;i++){
   const b=c4[i],closeTime=b.timestamp+I4;
   if(active){
     const stop=active.dir==="LONG"?b.low<=active.stop:b.high>=active.stop;
     const target=active.dir==="LONG"?b.high>=active.target:b.low<=active.target;
     if(stop||target){const exit=stop?active.stop:active.target,reason=stop?"STOP":"TARGET",raw=pct(active.dir,active.entry,exit);trades.push({...active,exitTime:closeTime,exit,reason,grossPct:raw,holdMinutes:(closeTime-active.entryTime)/60000});active=null;}
   }
   if(active)continue;
   const dir=macroAt(daily,closeTime),k=ks[i-29],extreme=dir==="LONG"?k<20:dir==="SHORT"?k>80:false;
   if(!dir||!extreme)continue;
   const vol=atr(c4.slice(0,i+1),14);if(!(vol>0))continue;
   const entry=c4[i+1].open,stop=dir==="LONG"?entry-2*vol:entry+2*vol,target=dir==="LONG"?entry+5*vol:entry-5*vol;
   active={pair,strategy:"V29_SIMPLE",dir,setupTime:closeTime,entryTime:c4[i+1].timestamp,entryIndex:i+1,entry,stop,target};
 }
 if(active){const b=c4.at(-1),raw=pct(active.dir,active.entry,b.close);trades.push({...active,exitTime:b.timestamp+I4,exit:b.close,reason:"END",grossPct:raw,holdMinutes:(b.timestamp+I4-active.entryTime)/60000});}
 return trades.map(x=>({...x,netPct:x.grossPct-costBps/100,oos:x.entryTime>=OOS}));
}
async function appendArchive(url,file,tmp,rows){
 const zip=path.join(tmp,file),res=await fetch(url,{signal:AbortSignal.timeout(30000)});
 if(!res.ok)throw new Error("HTTP "+res.status);
 fs.writeFileSync(zip,Buffer.from(await res.arrayBuffer()));
 const csv=execFileSync("unzip",["-p",zip],{encoding:"utf8",maxBuffer:150*1024*1024});
 for(const line of csv.trim().split(/\r?\n/)){const v=line.split(",");if(v.length<6)continue;const raw=Number(v[0]),t=raw>1e14?raw/1000:raw;if(Number.isFinite(t))rows.push({timestamp:t,open:+v[1],high:+v[2],low:+v[3],close:+v[4],volume:+v[5]});}
}
async function load(symbol){
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),"cx5m-")),rows=[];
 for(const month of MONTHS){
   const file=symbol+"-5m-"+month+".zip",url="https://data.binance.vision/data/spot/monthly/klines/"+symbol+"/5m/"+file;
   try{await appendArchive(url,file,tmp,rows);}
   catch(e){
     console.log("MONTHLY_MISSING "+symbol+" "+month+" "+e.message);
     if(month==="2026-11"){
       for(let start=1;start<=30;start+=5){
         const days=Array.from({length:Math.min(5,31-start)},(_,j)=>start+j);
         await Promise.all(days.map(async day=>{
           const date="2026-11-"+String(day).padStart(2,"0"),dailyFile=symbol+"-5m-"+date+".zip";
           const dailyUrl="https://data.binance.vision/data/spot/daily/klines/"+symbol+"/5m/"+dailyFile;
           try{await appendArchive(dailyUrl,dailyFile,tmp,rows);}catch(err){console.log("DAILY_MISSING "+symbol+" "+date+" "+err.message);}
         }));
       }
     }
   }
 }
 fs.rmSync(tmp,{recursive:true,force:true});
 rows.sort((a,b)=>a.timestamp-b.timestamp);
 const dedup=rows.filter((x,i)=>i===0||x.timestamp!==rows[i-1].timestamp),cutoff=Date.now()-2*I5;
 const usable=dedup.filter(x=>x.timestamp+I5<=cutoff);
 console.log("DATA "+symbol+" raw="+rows.length+" dedup="+dedup.length+" usable="+usable.length+" first="+(dedup[0]?.timestamp??"—")+" last="+(dedup.at(-1)?.timestamp??"—"));
 return usable;
}
async function main(){
 const configs=[];
 for(const setup of ["FAST_BIAS_FLIP","SWEEP","STOCH_TURN","BB_RECLAIM"])
 for(const mode of ["BOS_3","EMA8_RECLAIM"])
 for(const targetR of [1.5,2])
 for(const holdBars of [12,24])
 for(const costBps of [20,40])configs.push({setup,mode,targetR,holdBars,costBps});
 const all=new Map(configs.map(q=>[JSON.stringify(q),[]])),baseline=new Map([20,40].map(c=>[c,[]])),coverage=[];
 for(const symbol of SYMBOLS){
   const bars=await load(symbol);if(bars.length<12000){console.log("SKIP "+symbol+" bars="+bars.length);continue;}
   const c4=aggregate(bars,I4),daily=dailyFrom4h(c4);
   coverage.push({pair:symbol,bars5m:bars.length,bars4h:c4.length,from:new Date(bars[0].timestamp).toISOString(),to:new Date(bars.at(-1).timestamp).toISOString()});
   for(const cost of [20,40])baseline.get(cost).push(...runV29(symbol,c4,daily,cost));
   for(const setup of ["FAST_BIAS_FLIP","SWEEP","STOCH_TURN","BB_RECLAIM"])for(const mode of ["BOS_3","EMA8_RECLAIM"])for(const targetR of [1.5,2])for(const holdBars of [12,24]){
     const t=runCounter(symbol,bars,c4,daily,setup,mode,targetR,holdBars);
     for(const cost of [20,40])all.get(JSON.stringify({setup,mode,targetR,holdBars,costBps:cost})).push(...t.map(x=>({...x,netPct:x.grossPct-cost/100,oos:x.entryTime>=OOS})));
   }
 }
 if(coverage.length<8)throw new Error("Insufficient coverage: "+coverage.length+" pairs");
 const summary=configs.map(q=>{
   const t=all.get(JSON.stringify(q)),o=t.filter(x=>x.entryTime>=OOS),prior=t.filter(x=>x.entryTime<OOS);
   return{...q,holdHours:q.holdBars*5/60,full:metrics(t.filter(x=>x.reason!=="END")),fullIncludingOpen:metrics(t),preNov:metrics(prior.filter(x=>x.reason!=="END")),nov:metrics(o.filter(x=>x.reason!=="END")),periods:periodMetrics(t.filter(x=>x.reason!=="END")),novByDirection:{LONG:metrics(o.filter(x=>x.dir==="LONG"&&x.reason!=="END")),SHORT:metrics(o.filter(x=>x.dir==="SHORT"&&x.reason!=="END"))},novByPair:coverage.map(p=>({pair:p.pair,...metrics(o.filter(x=>x.pair===p.pair&&x.reason!=="END"))}))};
 });
 const v29=Object.fromEntries([20,40].map(c=>{const t=baseline.get(c),closed=t.filter(x=>x.reason!=="END");return[String(c),{costBps:c,full:metrics(closed),fullIncludingOpen:metrics(t),nov:metrics(closed.filter(x=>x.entryTime>=OOS)),preNov:metrics(closed.filter(x=>x.entryTime<OOS)),periods:periodMetrics(closed),trades:t}];}));
 const report={generatedAt:new Date().toISOString(),dataSource:"Binance public spot 5m klines, Aug-Nov 2026; 4H bars aggregated from the same 5m series",universe:coverage,methodology:{purpose:"Research an independent early-reversal sleeve that can run beside V29 SIMPLE; test a fast daily EMA5/13 flip before the slower daily EMA8/21 macro changes.",macro:"Require a completed UTC daily EMA8/21 direction and take only the opposite direction; daily EMA uses at least 25 completed days.",setups:{FAST_BIAS_FLIP:"A completed daily EMA5/13 fast bias newly flips (price confirms EMA5 and EMA5 slope) while still opposite the slower daily EMA8/21 macro; within 24h, a closed 4H candle breaks the preceding 6-bar range and closes in the reversal-side 40% of its range.",SWEEP:"Closed 4H candle sweeps the previous 8 completed 4H-bar low/high and closes back inside the prior range; close must finish in the reversal-side 45% of the candle range.",STOCH_TURN:"Countertrend 4H Stoch RSI turn from an extreme: K<20 and rising for LONG against daily SHORT; K>80 and falling for SHORT against daily LONG.",BB_RECLAIM:"Closed 4H candle pierces the 2-standard-deviation 20-close Bollinger band and closes back inside it, in the countertrend direction."},entries:"After a confirmed 4H setup, allow up to 60 minutes. BOS_3 requires a 5m close through the preceding 3-bar high/low. EMA8_RECLAIM requires a 5m close crossing EMA8 with EMA8 slope in the reversal direction. Fill at the next 5m open.",risk:"Stop beyond the most extreme high/low of the previous 12 5m candles plus 0.15x 5m ATR(14). Reject risk smaller than 0.5x or larger than 3x ATR. Targets 1.5R or 2R; time exits at 1h or 2h. Stop-first if stop and target are both touched in one candle.",cost:"20bps and 40bps round-trip costs. V29 comparison is replayed on the identical 4H candles with its 2x ATR stop / 5x ATR target and next-4H-open entry.",split:"August-October is prior sample; November 2026 is held-out month. Report breaks results into Aug, Sep, Oct, Nov.",sizing:"Trade-level returns are price return less round-trip cost; this test does not imply portfolio leverage, size, or compounding.",limitations:"Binance spot OHLCV only; 5m candle data cannot resolve the exact order of intrabar stop and target, so stop wins when both hit. This is a research comparison, not live execution."},v29,summary,trades:Object.fromEntries(configs.map(q=>[JSON.stringify(q),all.get(JSON.stringify(q))]))};
 fs.mkdirSync("artifacts",{recursive:true});fs.writeFileSync("artifacts/countertrend-5m-reversal.json",JSON.stringify(report,null,2));
 const compact={generatedAt:report.generatedAt,coverage, v29:Object.fromEntries([20,40].map(c=>[c,{full:v29[c].full,nov:v29[c].nov,periods:v29[c].periods}])),topNovember:summary.filter(x=>x.costBps===20).sort((a,b)=>(b.nov.expectancyPct??-999)-(a.nov.expectancyPct??-999)).slice(0,12).map(x=>({setup:x.setup,mode:x.mode,targetR:x.targetR,holdHours:x.holdHours,full:x.full,preNov:x.preNov,nov:x.nov,periods:x.periods,novByDirection:x.novByDirection}))};
 fs.writeFileSync("artifacts/countertrend-5m-summary.json",JSON.stringify(compact,null,2));console.log("SUMMARY "+JSON.stringify(compact));
}
main().catch(e=>{console.error(e);process.exitCode=1;});
