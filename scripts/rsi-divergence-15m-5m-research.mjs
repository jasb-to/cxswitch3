#!/usr/bin/env node
/**
 * Research-only 15m RSI-divergence reversal replay.
 * Confirmed 2+2 swing pivot divergence against daily EMA8/21; 5m execution.
 * Includes Nov holdout and Dec 1-3 forward data; no production imports.
 */
import fs from "node:fs";import os from "node:os";import path from "node:path";import{execFileSync}from"node:child_process";
const SYMBOLS=["BTCUSDT","ETHUSDT","SOLUSDT","HYPEUSDT","DOGEUSDT","LINKUSDT","ZECUSDT","VIRTUALUSDT","NEARUSDT","SUIUSDT"];
const MONTHS=["2026-08","2026-09","2026-10","2026-11"],DEC_DAYS=["2026-12-01","2026-12-02","2026-12-03"];
const I5=300000,I15=900000,I4=14400000,DAY=86400000,NOV=Date.parse("2026-11-01T00:00:00Z"),DEC=Date.parse("2026-12-01T00:00:00Z");
const mean=a=>a.length?a.reduce((x,y)=>x+y,0)/a.length:0;
const ema=(a,p)=>{if(!a.length)return[];const k=2/(p+1),o=[a[0]];for(let i=1;i<a.length;i++)o.push(a[i]*k+o[i-1]*(1-k));return o;};
function rsiSeries(a,p=14){if(a.length<=p)return[];let g=0,l=0;for(let i=1;i<=p;i++){const d=a[i]-a[i-1];if(d>0)g+=d;else l-=d;}let ag=g/p,al=l/p,o=[Math.round((al===0?100:100-100/(1+ag/al))*10)/10];for(let i=p+1;i<a.length;i++){const d=a[i]-a[i-1];ag=(ag*(p-1)+Math.max(d,0))/p;al=(al*(p-1)+Math.max(-d,0))/p;o.push(Math.round((al===0?100:100-100/(1+ag/al))*10)/10);}return o;}
function atr(b,p=14){const tr=[];for(let i=Math.max(1,b.length-p);i<b.length;i++){const x=b[i],q=b[i-1];tr.push(Math.max(x.high-x.low,Math.abs(x.high-q.close),Math.abs(x.low-q.close)));}return mean(tr);}
function pack(g,t){return{timestamp:t,open:g[0].open,high:Math.max(...g.map(x=>x.high)),low:Math.min(...g.map(x=>x.low)),close:g.at(-1).close,volume:g.reduce((s,x)=>s+x.volume,0)};}
function aggregate(b,interval){const out=[],n=interval/I5;let g=[],start=null;for(const x of b){const t=Math.floor(x.timestamp/interval)*interval;if(start!==null&&t!==start){if(g.length===n)out.push(pack(g,start));g=[];}if(start!==t)start=t;g.push(x);}if(g.length===n)out.push(pack(g,start));return out;}
function dailyFrom4h(b){const m=new Map();for(const x of b){const t=Math.floor(x.timestamp/DAY)*DAY;if(!m.has(t))m.set(t,[]);m.get(t).push(x);}return[...m.entries()].filter(([,v])=>v.length===6).map(([t,v])=>pack(v,t));}
function macroAt(d,time){const v=d.filter(x=>x.timestamp+DAY<=time);if(v.length<25)return null;const c=v.map(x=>x.close),a=ema(c,8).at(-1),b=ema(c,21).at(-1);return a>b?"LONG":a<b?"SHORT":null;}
function isPivotLow(b,i){const v=b[i].low;for(let k=1;k<=2;k++)if(v>=b[i-k].low||v>=b[i+k].low)return false;return true;}
function isPivotHigh(b,i){const v=b[i].high;for(let k=1;k<=2;k++)if(v<=b[i-k].high||v<=b[i+k].high)return false;return true;}
function buildEvents(m15,daily,lookback,divPts,volMult){
 const closes=m15.map(x=>x.close),rsi=rsiSeries(closes),lows=[],highs=[],events=[];
 for(let p=2;p<m15.length-2;p++){
   const confirmIndex=p+2,confirmTime=m15[confirmIndex].timestamp+I15,macro=macroAt(daily,confirmTime);
   if(!macro)continue;
   const rv=rsi[p-14];if(!Number.isFinite(rv))continue;
   const volBase=mean(m15.slice(Math.max(0,p-20),p).map(x=>x.volume));
   const volRatio=volBase>0?m15[p].volume/volBase:0;
   const volPass=volMult===0||volRatio>=volMult;
   const av=atr(m15.slice(0,p+1),14);
   if(!(av>0))continue;
   if(macro==="SHORT"&&isPivotLow(m15,p)){
     const prev=[...lows].reverse().find(x=>p-x.index>=4&&p-x.index<=lookback);
     if(prev&&m15[p].low<prev.price-0.05*av&&rv>=prev.rsi+divPts&&volPass)
       events.push({confirmTime,dir:"LONG",macro,pivotIndex:p,extreme:m15[p].low,prevPivot:prev.price,rsiNow:rv,rsiPrev:prev.rsi,volumeRatio:volRatio});
     lows.push({index:p,price:m15[p].low,rsi:rv});
   }
   if(macro==="LONG"&&isPivotHigh(m15,p)){
     const prev=[...highs].reverse().find(x=>p-x.index>=4&&p-x.index<=lookback);
     if(prev&&m15[p].high>prev.price+0.05*av&&rv<=prev.rsi-divPts&&volPass)
       events.push({confirmTime,dir:"SHORT",macro,pivotIndex:p,extreme:m15[p].high,prevPivot:prev.price,rsiNow:rv,rsiPrev:prev.rsi,volumeRatio:volRatio});
     highs.push({index:p,price:m15[p].high,rsi:rv});
   }
   while(lows.length&&p-lows[0].index>lookback)lows.shift();
   while(highs.length&&p-highs[0].index>lookback)highs.shift();
 }
 return events.sort((a,b)=>a.confirmTime-b.confirmTime);
}
function trigger(mode,bars,i,e8){
 if(mode==="BOS3"){const prior=bars.slice(i-3,i);return bars[i].close>Math.max(...prior.map(x=>x.high))?"LONG":bars[i].close<Math.min(...prior.map(x=>x.low))?"SHORT":null;}
 if(mode==="EMA8"){if(i<1)return null;return bars[i-1].close<=e8[i-1]&&bars[i].close>e8[i]&&e8[i]>e8[i-1]?"LONG":bars[i-1].close>=e8[i-1]&&bars[i].close<e8[i]&&e8[i]<e8[i-1]?"SHORT":null;}
 return null;
}
function pct(d,e,x){return(d==="LONG"?x-e:e-x)/e*100;}
function metrics(t){
 const r=t.map(x=>x.netPct),w=r.filter(x=>x>0),l=r.filter(x=>x<0),gw=w.reduce((a,b)=>a+b,0),gl=-l.reduce((a,b)=>a+b,0),rp=t.map(x=>Math.abs(x.entry-x.stop)/x.entry*100),rm=t.map((x,i)=>rp[i]?x.netPct/rp[i]:0),rw=rm.filter(x=>x>0),rl=rm.filter(x=>x<0),grw=rw.reduce((a,b)=>a+b,0),grl=-rl.reduce((a,b)=>a+b,0);
 return{trades:r.length,wins:w.length,losses:l.length,winRatePct:r.length?+(w.length/r.length*100).toFixed(2):null,expectancyPct:r.length?+mean(r).toFixed(4):null,pf:gl?+(gw/gl).toFixed(3):gw?"Infinity":null,netPct:+r.reduce((a,b)=>a+b,0).toFixed(3),avgRiskPct:+mean(rp).toFixed(3),expectancyR:r.length?+mean(rm).toFixed(4):null,pfR:grl?+(grw/grl).toFixed(3):grw?"Infinity":null,netR:+rm.reduce((a,b)=>a+b,0).toFixed(3),targets:t.filter(x=>x.reason==="TARGET").length,stops:t.filter(x=>x.reason==="STOP").length,times:t.filter(x=>x.reason==="TIME").length,avgDelayMin:+mean(t.map(x=>x.delayMin)).toFixed(1),avgHoldMin:+mean(t.map(x=>x.holdMin)).toFixed(1)};
}
function runCandidate(pair,bars,events,q){
 const out=[];let active=null,armed=null,ei=0;const e8=ema(bars.map(x=>x.close),8);
 for(let i=200;i<bars.length-1;i++){
   const b=bars[i];
   if(active){
     const sl=active.dir==="LONG"?b.low<=active.stop:b.high>=active.stop,tp=active.dir==="LONG"?b.high>=active.target:b.low<=active.target;
     let reason=null,exit=null;if(sl||tp){reason=sl?"STOP":"TARGET";exit=sl?active.stop:active.target;}else if(i-active.entryIndex+1>=q.holdBars){reason="TIME";exit=b.close;}
     if(reason){const raw=pct(active.dir,active.entry,exit);out.push({...active,exitTime:b.timestamp+I5,exit,reason,grossPct:raw,netPct:raw-q.costBps/100,holdMin:(b.timestamp+I5-active.entryTime)/60000});active=null;}
   }
   if(active)continue;
   while(ei<events.length&&events[ei].confirmTime<b.timestamp)ei++;
   if(ei<events.length&&events[ei].confirmTime===b.timestamp){
     const ev=events[ei];armed={...ev,setupTime:ev.confirmTime,expires:ev.confirmTime+q.entryWindowBars*I5};ei++;
   }
   if(!armed)continue;
   if(b.timestamp>=armed.expires){armed=null;continue;}
   if(b.timestamp<armed.setupTime)continue;
   const dir=trigger(q.trigger,bars,i,e8);if(dir!==armed.dir)continue;
   const vol=atr(bars.slice(0,i+1),14);if(!(vol>0)){armed=null;continue;}
   const entry=bars[i+1].open,buffer=0.15*vol,stop=armed.dir==="LONG"?armed.extreme-buffer:armed.extreme+buffer,risk=Math.abs(entry-stop);
   if((armed.dir==="LONG"&&stop>=entry)||(armed.dir==="SHORT"&&stop<=entry)||risk<0.5*vol||risk>3*vol){armed=null;continue;}
   const target=armed.dir==="LONG"?entry+q.targetR*risk:entry-q.targetR*risk;
   active={pair,setup:"RSI_DIVERGENCE_15M",lookback:q.lookback,divPts:q.divPts,volMult:q.volMult,trigger:q.trigger,targetR:q.targetR,holdBars:q.holdBars,entryWindowBars:q.entryWindowBars,dir:armed.dir,macro:armed.macro,pivotIndex:armed.pivotIndex,extreme:armed.extreme,prevPivot:armed.prevPivot,rsiNow:armed.rsiNow,rsiPrev:armed.rsiPrev,volumeRatio:armed.volumeRatio,setupTime:armed.setupTime,entryTime:bars[i+1].timestamp,entryIndex:i+1,entry,stop,target,riskATR:risk/vol,delayMin:(bars[i+1].timestamp-armed.setupTime)/60000};
   armed=null;
 }
 if(active){const b=bars.at(-1),raw=pct(active.dir,active.entry,b.close);out.push({...active,exitTime:b.timestamp+I5,exit:b.close,reason:"END",grossPct:raw,netPct:raw-q.costBps/100,holdMin:(b.timestamp+I5-active.entryTime)/60000});}
 return out;
}
function runV29(pair,h4,daily,cost){
 const out=[],cl=h4.map(x=>x.close),rsi=rsiSeries(cl),raw=[];
 for(let i=13;i<rsi.length;i++){const w=rsi.slice(i-13,i+1),lo=Math.min(...w),hi=Math.max(...w);raw.push(hi===lo?50:(rsi[i]-lo)/(hi-lo)*100);}
 const ks=[];for(let i=2;i<raw.length;i++)ks.push(Math.round(mean(raw.slice(i-2,i+1))*10)/10);
 let active=null;
 for(let i=30;i<h4.length-1;i++){
   const closeTime=h4[i].timestamp+I4,b=h4[i];
   if(active){const sl=active.dir==="LONG"?b.low<=active.stop:b.high>=active.stop,tp=active.dir==="LONG"?b.high>=active.target:b.low<=active.target;if(sl||tp){const exit=sl?active.stop:active.target,reason=sl?"STOP":"TARGET",gross=pct(active.dir,active.entry,exit);out.push({...active,exitTime:closeTime,exit,reason,grossPct:gross,netPct:gross-cost/100,holdMin:(closeTime-active.entryTime)/60000});active=null;}}
   if(active)continue;
   const d=macroAt(daily,closeTime),k=ks[i-29],ready=d==="LONG"?k<20:d==="SHORT"?k>80:false;if(!d||!ready)continue;
   const v=atr(h4.slice(0,i+1),14),entry=h4[i+1].open;if(!(v>0))continue;
   active={pair,dir:d,entryTime:h4[i+1].timestamp,entry,stop:d==="LONG"?entry-2*v:entry+2*v,target:d==="LONG"?entry+5*v:entry-5*v};
 }
 if(active){const b=h4.at(-1),gross=pct(active.dir,active.entry,b.close);out.push({...active,exitTime:b.timestamp+I4,exit:b.close,reason:"END",grossPct:gross,netPct:gross-cost/100,holdMin:(b.timestamp+I4-active.entryTime)/60000});}
 return out;
}
async function append(url,file,tmp,rows){const zip=path.join(tmp,file),r=await fetch(url,{signal:AbortSignal.timeout(30000)});if(!r.ok)throw new Error("HTTP "+r.status);fs.writeFileSync(zip,Buffer.from(await r.arrayBuffer()));const csv=execFileSync("unzip",["-p",zip],{encoding:"utf8",maxBuffer:150*1024*1024});for(const line of csv.trim().split(/\r?\n/)){const v=line.split(",");if(v.length<6)continue;const t0=Number(v[0]),t=t0>1e14?t0/1000:t0;if(Number.isFinite(t))rows.push({timestamp:t,open:+v[1],high:+v[2],low:+v[3],close:+v[4],volume:+v[5]});}}
async function load(symbol){
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),"rsi-div-")),rows=[];
 for(const month of MONTHS){const file=symbol+"-5m-"+month+".zip",url="https://data.binance.vision/data/spot/monthly/klines/"+symbol+"/5m/"+file;try{await append(url,file,tmp,rows);}catch(e){console.log("MONTHLY_MISSING "+symbol+" "+month+" "+e.message);if(month==="2026-11"){for(let s=1;s<=30;s+=5){const days=Array.from({length:Math.min(5,31-s)},(_,j)=>s+j);await Promise.all(days.map(async day=>{const date="2026-11-"+String(day).padStart(2,"0"),f=symbol+"-5m-"+date+".zip",u="https://data.binance.vision/data/spot/daily/klines/"+symbol+"/5m/"+f;try{await append(u,f,tmp,rows);}catch(err){console.log("DAILY_MISSING "+symbol+" "+date+" "+err.message);}}));}}}}
 for(const date of DEC_DAYS){const f=symbol+"-5m-"+date+".zip",u="https://data.binance.vision/data/spot/daily/klines/"+symbol+"/5m/"+f;try{await append(u,f,tmp,rows);}catch(e){console.log("DAILY_MISSING "+symbol+" "+date+" "+e.message);}}
 fs.rmSync(tmp,{recursive:true,force:true});rows.sort((a,b)=>a.timestamp-b.timestamp);const d=rows.filter((x,i)=>i===0||x.timestamp!==rows[i-1].timestamp),usable=d.filter(x=>x.timestamp+I5<=Date.now()-2*I5),counts=new Map();for(const x of usable){const k=new Date(x.timestamp).toISOString().slice(0,10);counts.set(k,(counts.get(k)||0)+1);}
 const nov=Array.from({length:30},(_,i)=>"2026-11-"+String(i+1).padStart(2,"0")).filter(k=>(counts.get(k)||0)>=286).length,dec=DEC_DAYS.filter(k=>(counts.get(k)||0)>=286).length;
 console.log("DATA "+symbol+" bars="+usable.length+" nov="+nov+"/30 dec="+dec+"/3 first="+new Date(usable[0].timestamp).toISOString()+" last="+new Date(usable.at(-1).timestamp).toISOString());
 if(nov<29||dec<2||usable.length<12000)throw new Error("Bad coverage "+symbol+" Nov="+nov+" Dec="+dec+" bars="+usable.length);
 return usable;
}
function split(t){const m={AUG:[],SEP:[],OCT:[],NOV:[],DEC:[]};for(const x of t){const n=new Date(x.entryTime).getUTCMonth();m[["JAN","FEB","MAR","APR","MAY","JUN","JUL","AUG","SEP","OCT","NOV","DEC"][n]].push(x);}return Object.fromEntries(Object.entries(m).map(([k,v])=>[k,metrics(v.filter(x=>x.reason!=="END"))]));}
async function main(){
 const configs=[];for(const lookback of [96,192])for(const divPts of [2,4])for(const volMult of [0,1.25])for(const trigger of ["BOS3","EMA8"])for(const targetR of [1.5,2])for(const holdBars of [12,24])for(const entryWindowBars of [6,12])for(const costBps of [20,40])configs.push({lookback,divPts,volMult,trigger,targetR,holdBars,entryWindowBars,costBps});
 const variants=[];for(const lookback of [96,192])for(const divPts of [2,4])for(const volMult of [0,1.25])variants.push({lookback,divPts,volMult});
 const all=new Map(configs.map(q=>[JSON.stringify(q),[]])),v29=new Map([20,40].map(c=>[c,[]])),coverage=[];
 for(const pair of SYMBOLS){const bars=await load(pair),m15=aggregate(bars,I15),h4=aggregate(bars,I4),daily=dailyFrom4h(h4);if(m15.length<3000)throw new Error("Insufficient 15m bars "+pair);coverage.push({pair,bars5m:bars.length,bars15m:m15.length,bars4h:h4.length,from:new Date(bars[0].timestamp).toISOString(),to:new Date(bars.at(-1).timestamp).toISOString()});
   for(const cost of [20,40])v29.get(cost).push(...runV29(pair,h4,daily,cost));
   const eventCache=new Map(variants.map(v=>[JSON.stringify(v),buildEvents(m15,daily,v.lookback,v.divPts,v.volMult)]));
   for(const v of variants){const ev=eventCache.get(JSON.stringify(v));for(const q of configs.filter(x=>x.lookback===v.lookback&&x.divPts===v.divPts&&x.volMult===v.volMult)){const trades=runCandidate(pair,bars,ev,q);all.get(JSON.stringify(q)).push(...trades);}}
 }
 if(coverage.length!==SYMBOLS.length)throw new Error("Incomplete universe "+coverage.length);
 const summary=configs.map(q=>{const t=all.get(JSON.stringify(q)),closed=t.filter(x=>x.reason!=="END");return{...q,full:metrics(closed),preNov:metrics(closed.filter(x=>x.entryTime<NOV)),nov:metrics(closed.filter(x=>x.entryTime>=NOV&&x.entryTime<DEC)),dec:metrics(closed.filter(x=>x.entryTime>=DEC)),byMonth:split(closed),byDirection:{LONG:metrics(closed.filter(x=>x.dir==="LONG")),SHORT:metrics(closed.filter(x=>x.dir==="SHORT"))}};});
 const base=Object.fromEntries([20,40].map(cost=>{const t=v29.get(cost),closed=t.filter(x=>x.reason!=="END");return[String(cost),{full:metrics(closed),nov:metrics(closed.filter(x=>x.entryTime>=NOV&&x.entryTime<DEC)),dec:metrics(closed.filter(x=>x.entryTime>=DEC)),byMonth:split(closed)}];}));
 const report={generatedAt:new Date().toISOString(),dataSource:"Binance Vision spot 5m klines Aug-Nov monthly (Nov daily fallback) and Dec 1-3 daily; 15m/4h aggregated from same 5m source.",coverage,methodology:{setup:"Confirmed 2-left/2-right 15m swing pivots. Countertrend to completed daily EMA8/21. LONG: new confirmed pivot low is at least 0.05x 15m ATR below previous confirmed pivot low while RSI(14) is 2 or 4 points higher. SHORT: new pivot high is at least 0.05x ATR above previous high while RSI is 2 or 4 points lower. Pivots must be 1h-24/48h apart. Optional volume filter: pivot-bar volume at least 1.25x previous 20 15m bars.",execution:"After the second pivot is confirmed by two 15m bars (30 minutes after pivot), allow 30/60 minutes for 5m BOS3 or EMA8 reclaim; enter next 5m open.",risk:"Stop 0.15x 5m ATR beyond divergence pivot. Reject risk <0.5x or >3x 5m ATR. Target 1.5R/2R; maximum hold 1h/2h. Stop-first on ambiguous 5m candle.",cost:"20 or 40 bps round-trip, deducted from every trade. R expectancy uses net trade return divided by initial entry-to-stop risk.",baseline:"V29 replayed on same data aggregated to 4H, using completed daily EMA8/21, rounded Stoch RSI K thresholds, next 4H open, 2x ATR stop / 5x ATR target.",split:"Aug-Oct prior sample; Nov holdout; Dec 1-3 forward-validation window. HYPE data begins Sep 24.",limitations:"Spot OHLCV; does not include order book, funding, slippage beyond fixed cost, or portfolio overlap."},v29:base,summary,trades:Object.fromEntries(configs.map(q=>[JSON.stringify(q),all.get(JSON.stringify(q))]))};
 fs.mkdirSync("artifacts",{recursive:true});fs.writeFileSync("artifacts/rsi-divergence-research.json",JSON.stringify(report,null,2));
 const compact={generatedAt:report.generatedAt,coverage,v29:base,topFull:summary.filter(x=>x.costBps===20).sort((a,b)=>(b.full.expectancyR??-999)-(a.full.expectancyR??-999)).slice(0,12),topNov:summary.filter(x=>x.costBps===20).sort((a,b)=>(b.nov.expectancyR??-999)-(a.nov.expectancyR??-999)).slice(0,12)};
 fs.writeFileSync("artifacts/rsi-divergence-summary.json",JSON.stringify(compact,null,2));console.log("SUMMARY "+JSON.stringify(compact));
}
main().catch(e=>{console.error(e);process.exitCode=1;});
