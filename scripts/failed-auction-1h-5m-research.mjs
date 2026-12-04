#!/usr/bin/env node
/**
 * Research-only failed-auction reversal replay.
 * 1H sweep/reclaim + 5m market-structure execution; strict countertrend to completed daily EMA8/21.
 * Includes November OOS and Dec 1-3 forward validation; never imports production signal code.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {execFileSync} from "node:child_process";

const SYMBOLS=["BTCUSDT","ETHUSDT","SOLUSDT","HYPEUSDT","DOGEUSDT","LINKUSDT","ZECUSDT","VIRTUALUSDT","NEARUSDT","SUIUSDT"];
const MONTHS=["2026-08","2026-09","2026-10","2026-11"];
const DEC_DAYS=["2026-12-01","2026-12-02","2026-12-03"];
const I5=300000,I1=3600000,I4=14400000,DAY=86400000;
const NOV=Date.parse("2026-11-01T00:00:00Z"),DEC=Date.parse("2026-12-01T00:00:00Z");
const mean=a=>a.length?a.reduce((x,y)=>x+y,0)/a.length:0;
const ema=(a,p)=>{if(!a.length)return[];const k=2/(p+1),o=[a[0]];for(let i=1;i<a.length;i++)o.push(a[i]*k+o[i-1]*(1-k));return o;};
function rsiSeries(a,p=14){
 if(a.length<=p)return[];let g=0,l=0;
 for(let i=1;i<=p;i++){const d=a[i]-a[i-1];if(d>0)g+=d;else l-=d;}
 let ag=g/p,al=l/p,out=[Math.round((al===0?100:100-100/(1+ag/al))*10)/10];
 for(let i=p+1;i<a.length;i++){const d=a[i]-a[i-1];ag=(ag*(p-1)+Math.max(d,0))/p;al=(al*(p-1)+Math.max(-d,0))/p;out.push(Math.round((al===0?100:100-100/(1+ag/al))*10)/10);}
 return out;
}
function stochKSeries(a){
 const r=rsiSeries(a),raw=[];for(let i=13;i<r.length;i++){const w=r.slice(i-13,i+1),lo=Math.min(...w),hi=Math.max(...w);raw.push(hi===lo?50:(r[i]-lo)/(hi-lo)*100);}
 const k=[];for(let i=2;i<raw.length;i++)k.push(Math.round(mean(raw.slice(i-2,i+1))*10)/10);return k;
}
function atr(bars,p=14){
 const tr=[];for(let i=Math.max(1,bars.length-p);i<bars.length;i++){const x=bars[i],q=bars[i-1];tr.push(Math.max(x.high-x.low,Math.abs(x.high-q.close),Math.abs(x.low-q.close)));}return mean(tr);
}
function aggregate(bars,interval){
 const out=[],n=interval/I5;let group=[],start=null;
 for(const b of bars){const t=Math.floor(b.timestamp/interval)*interval;
   if(start!==null&&t!==start){if(group.length===n)out.push(pack(group,start));group=[];}
   if(start!==t)start=t;group.push(b);
 }
 if(group.length===n)out.push(pack(group,start));
 return out;
}
function pack(g,t){return{timestamp:t,open:g[0].open,high:Math.max(...g.map(x=>x.high)),low:Math.min(...g.map(x=>x.low)),close:g.at(-1).close,volume:g.reduce((s,x)=>s+x.volume,0)};}
function dailyFrom4h(bars){
 const m=new Map();for(const b of bars){const t=Math.floor(b.timestamp/DAY)*DAY;if(!m.has(t))m.set(t,[]);m.get(t).push(b);}
 return [...m.entries()].filter(([,v])=>v.length===6).map(([timestamp,v])=>pack(v,timestamp));
}
function macroAt(d,closeTime){
 const x=d.filter(z=>z.timestamp+DAY<=closeTime);if(x.length<25)return null;
 const c=x.map(z=>z.close),a=ema(c,8).at(-1),b=ema(c,21).at(-1);return a>b?"LONG":a<b?"SHORT":null;
}
function setupAt(h1,i,daily,lookback,volMult,closeStrength){
 const b=h1[i],closeTime=b.timestamp+I1,macro=macroAt(daily,closeTime);
 if(!macro||i<Math.max(lookback,25))return null;
 const prior=h1.slice(i-lookback,i),volBase=mean(h1.slice(i-24,i).map(x=>x.volume));
 if(!volBase||b.volume/volBase<volMult)return null;
 const range=Math.max(1e-12,b.high-b.low),pos=(b.close-b.low)/range;
 if(macro==="SHORT"){
   const level=Math.min(...prior.map(x=>x.low));
   if(b.low<level&&b.close>level&&pos>=closeStrength)
     return{dir:"LONG",macro,level,extreme:b.low,setupTime:closeTime,volumeRatio:b.volume/volBase,rangePosition:pos};
 } else {
   const level=Math.max(...prior.map(x=>x.high));
   if(b.high>level&&b.close<level&&pos<=1-closeStrength)
     return{dir:"SHORT",macro,level,extreme:b.high,setupTime:closeTime,volumeRatio:b.volume/volBase,rangePosition:pos};
 }
 return null;
}
function trigger(mode,bars,i,fastEma){
 if(mode==="BOS3"||mode==="BOS6"){
   const n=mode==="BOS3"?3:6,prior=bars.slice(i-n,i);
   return bars[i].close>(mode&&bars[i].close>0?Math.max(...prior.map(x=>x.high)):Infinity) ? "LONG" :
          bars[i].close<Math.min(...prior.map(x=>x.low)) ? "SHORT" : null;
 }
 if(mode==="EMA8"){
   const e=fastEma;
   if(i<1)return null;
   return bars[i-1].close<=e[i-1]&&bars[i].close>e[i]&&e[i]>e[i-1]?"LONG":
          bars[i-1].close>=e[i-1]&&bars[i].close<e[i]&&e[i]<e[i-1]?"SHORT":null;
 }
 return null;
}
function pct(dir,e,x){return(dir==="LONG"?x-e:e-x)/e*100;}
function metrics(t){
 const r=t.map(x=>x.netPct),w=r.filter(x=>x>0),l=r.filter(x=>x<0),gw=w.reduce((a,b)=>a+b,0),gl=-l.reduce((a,b)=>a+b,0);
 const rp=t.map(x=>Math.abs(x.entry-x.stop)/x.entry*100),rm=t.map((x,i)=>rp[i]?x.netPct/rp[i]:0),rw=rm.filter(x=>x>0),rl=rm.filter(x=>x<0),grw=rw.reduce((a,b)=>a+b,0),grl=-rl.reduce((a,b)=>a+b,0);
 return{trades:r.length,wins:w.length,losses:l.length,winRatePct:r.length?+(w.length/r.length*100).toFixed(2):null,expectancyPct:r.length?+mean(r).toFixed(4):null,pf:gl?+(gw/gl).toFixed(3):gw?"Infinity":null,netPct:+r.reduce((a,b)=>a+b,0).toFixed(3),avgRiskPct:+mean(rp).toFixed(3),expectancyR:r.length?+mean(rm).toFixed(4):null,pfR:grl?+(grw/grl).toFixed(3):grw?"Infinity":null,netR:+rm.reduce((a,b)=>a+b,0).toFixed(3),targets:t.filter(x=>x.reason==="TARGET").length,stops:t.filter(x=>x.reason==="STOP").length,times:t.filter(x=>x.reason==="TIME").length,avgDelayMin:+mean(t.map(x=>x.delayMin)).toFixed(1),avgHoldMin:+mean(t.map(x=>x.holdMin)).toFixed(1)};
}
function split(t){
 const p={AUG:[],SEP:[],OCT:[],NOV:[],DEC:[]};
 for(const x of t){const m=new Date(x.entryTime).getUTCMonth();p[["JAN","FEB","MAR","APR","MAY","JUN","JUL","AUG","SEP","OCT","NOV","DEC"][m]].push(x);}
 return Object.fromEntries(Object.entries(p).filter(([k])=>["AUG","SEP","OCT","NOV","DEC"].includes(k)).map(([k,v])=>[k,metrics(v.filter(x=>x.reason!=="END"))]));
}
function runCounter(pair,bars,h1,h4,daily,q){
 const out=[];let active=null,armed=null,lastHour=-1,hi=0;
 const e8=ema(bars.map(x=>x.close),8);
 for(let i=200;i<bars.length-1;i++){
   const b=bars[i];
   while(hi<h1.length&&h1[hi].timestamp+I1<=b.timestamp)hi++;
   if(active){
     const sl=active.dir==="LONG"?b.low<=active.stop:b.high>=active.stop;
     const tp=active.dir==="LONG"?b.high>=active.target:b.low<=active.target;
     let reason=null,exit=null;if(sl||tp){reason=sl?"STOP":"TARGET";exit=sl?active.stop:active.target;}
     else if(i-active.entryIndex+1>=q.holdBars){reason="TIME";exit=b.close;}
     if(reason){const raw=pct(active.dir,active.entry,exit);out.push({...active,exitTime:b.timestamp+I5,exit,reason,grossPct:raw,netPct:raw-q.costBps/100,holdMin:(b.timestamp+I5-active.entryTime)/60000});active=null;}
   }
   if(active)continue;
   const closed=hi-1;
   if(closed>=Math.max(q.lookback,25)&&closed!==lastHour){
     lastHour=closed;
     const s=setupAt(h1,closed,daily,q.lookback,q.volMult,q.closeStrength);
     if(s)armed={...s,expires:s.setupTime+q.entryWindowBars*I5};
   }
   if(!armed)continue;
   if(b.timestamp>=armed.expires){armed=null;continue;}
   if(b.timestamp<armed.setupTime||i<30)continue;
   const tr=trigger(q.trigger,bars,i,e8);
   if(tr!==armed.dir)continue;
   const v=atr(bars.slice(0,i+1),14);if(!(v>0)){armed=null;continue;}
   const entry=bars[i+1].open,buffer=0.15*v;
   const stop=armed.dir==="LONG"?armed.extreme-buffer:armed.extreme+buffer;
   const risk=Math.abs(entry-stop);
   if((armed.dir==="LONG"&&stop>=entry)||(armed.dir==="SHORT"&&stop<=entry)||risk<0.5*v||risk>3*v){armed=null;continue;}
   const target=armed.dir==="LONG"?entry+q.targetR*risk:entry-q.targetR*risk;
   active={pair,setup:"FAILED_AUCTION",lookback:q.lookback,volMult:q.volMult,closeStrength:q.closeStrength,trigger:q.trigger,targetR:q.targetR,holdBars:q.holdBars,dir:armed.dir,macro:armed.macro,level:armed.level,sweepExtreme:armed.extreme,volumeRatio:armed.volumeRatio,setupTime:armed.setupTime,entryTime:bars[i+1].timestamp,entryIndex:i+1,entry,stop,target,riskATR:risk/v,delayMin:(bars[i+1].timestamp-armed.setupTime)/60000};
   armed=null;
 }
 if(active){const b=bars.at(-1),raw=pct(active.dir,active.entry,b.close);out.push({...active,exitTime:b.timestamp+I5,exit:b.close,reason:"END",grossPct:raw,netPct:raw-q.costBps/100,holdMin:(b.timestamp+I5-active.entryTime)/60000});}
 return out;
}
function runV29(pair,h4,daily,costBps){
 const out=[],ks=stochKSeries(h4.map(x=>x.close));let active=null;
 for(let i=30;i<h4.length-1;i++){
   const b=h4[i],closeTime=b.timestamp+I4;
   if(active){
     const sl=active.dir==="LONG"?b.low<=active.stop:b.high>=active.stop,tp=active.dir==="LONG"?b.high>=active.target:b.low<=active.target;
     if(sl||tp){const exit=sl?active.stop:active.target,reason=sl?"STOP":"TARGET",raw=pct(active.dir,active.entry,exit);out.push({...active,exitTime:closeTime,exit,reason,grossPct:raw,netPct:raw-costBps/100,holdMin:(closeTime-active.entryTime)/60000});active=null;}
   }
   if(active)continue;
   const dir=macroAt(daily,closeTime),k=ks[i-29],ready=dir==="LONG"?k<20:dir==="SHORT"?k>80:false;
   if(!dir||!ready)continue;
   const v=atr(h4.slice(0,i+1),14),entry=h4[i+1].open;if(!(v>0))continue;
   const stop=dir==="LONG"?entry-2*v:entry+2*v,target=dir==="LONG"?entry+5*v:entry-5*v;
   active={pair,dir,entryTime:h4[i+1].timestamp,entry,stop,target,setupTime:closeTime,entryIndex:i+1};
 }
 if(active){const b=h4.at(-1),raw=pct(active.dir,active.entry,b.close);out.push({...active,exitTime:b.timestamp+I4,exit:b.close,reason:"END",grossPct:raw,netPct:raw-costBps/100,holdMin:(b.timestamp+I4-active.entryTime)/60000});}
 return out;
}
async function append(url,file,tmp,rows){
 const zip=path.join(tmp,file),res=await fetch(url,{signal:AbortSignal.timeout(30000)});if(!res.ok)throw new Error("HTTP "+res.status);
 fs.writeFileSync(zip,Buffer.from(await res.arrayBuffer()));const csv=execFileSync("unzip",["-p",zip],{encoding:"utf8",maxBuffer:150*1024*1024});
 for(const line of csv.trim().split(/\r?\n/)){const v=line.split(",");if(v.length<6)continue;const raw=Number(v[0]),t=raw>1e14?raw/1000:raw;if(Number.isFinite(t))rows.push({timestamp:t,open:+v[1],high:+v[2],low:+v[3],close:+v[4],volume:+v[5]});}
}
async function load(symbol){
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),"failed-auction-")),rows=[];
 for(const month of MONTHS){
   const file=symbol+"-5m-"+month+".zip",url="https://data.binance.vision/data/spot/monthly/klines/"+symbol+"/5m/"+file;
   try{await append(url,file,tmp,rows);}
   catch(e){
     console.log("MONTHLY_MISSING "+symbol+" "+month+" "+e.message);
     if(month==="2026-11"){
       for(let startDay=1;startDay<=30;startDay+=5){
         const days=Array.from({length:Math.min(5,31-startDay)},(_,j)=>startDay+j);
         await Promise.all(days.map(async day=>{
           const date="2026-11-"+String(day).padStart(2,"0"),dailyFile=symbol+"-5m-"+date+".zip";
           const dailyUrl="https://data.binance.vision/data/spot/daily/klines/"+symbol+"/5m/"+dailyFile;
           try{await append(dailyUrl,dailyFile,tmp,rows);}catch(err){console.log("DAILY_MISSING "+symbol+" "+date+" "+err.message);}
         }));
       }
     }
   }
 }
 for(const date of DEC_DAYS){
   const file=symbol+"-5m-"+date+".zip",url="https://data.binance.vision/data/spot/daily/klines/"+symbol+"/5m/"+file;
   try{await append(url,file,tmp,rows);}catch(e){console.log("DAILY_MISSING "+symbol+" "+date+" "+e.message);}
 }
 fs.rmSync(tmp,{recursive:true,force:true});
 rows.sort((a,b)=>a.timestamp-b.timestamp);
 const dedup=rows.filter((x,i)=>i===0||x.timestamp!==rows[i-1].timestamp),usable=dedup.filter(x=>x.timestamp+I5<=Date.now()-2*I5);
 const dayCount=new Map();
 for(const x of usable){const d=new Date(x.timestamp).toISOString().slice(0,10);dayCount.set(d,(dayCount.get(d)||0)+1);}
 const novComplete=Array.from({length:30},(_,i)=>"2026-11-"+String(i+1).padStart(2,"0")).filter(d=>(dayCount.get(d)||0)>=286).length;
 const decComplete=DEC_DAYS.filter(d=>(dayCount.get(d)||0)>=286).length;
 console.log("DATA "+symbol+" bars="+usable.length+" from="+(usable[0]?new Date(usable[0].timestamp).toISOString():"—")+" to="+(usable.at(-1)?new Date(usable.at(-1).timestamp).toISOString():"—")+" novDays="+novComplete+"/30 decDays="+decComplete+"/3");
 if(novComplete<29||decComplete<2)throw new Error("Incomplete data coverage for "+symbol+": November "+novComplete+"/30, December "+decComplete+"/3");
 return usable;
}
async function main(){
 const configs=[];
 for(const lookback of [24,48])for(const volMult of [0,1.25,1.5])for(const closeStrength of [0.55,0.65])for(const trigger of ["BOS3","BOS6","EMA8"])for(const targetR of [1.5,2])for(const holdBars of [12,24])for(const entryWindowBars of [6,12])for(const costBps of [20,40])
   configs.push({lookback,volMult,closeStrength,trigger,targetR,holdBars,entryWindowBars,costBps});
 const all=new Map(configs.map(q=>[JSON.stringify(q),[]])),v29=new Map([20,40].map(c=>[c,[]])),coverage=[];
 for(const pair of SYMBOLS){
   const bars=await load(pair);if(bars.length<12000)throw new Error("Insufficient bars for "+pair+": "+bars.length);
   const h1=aggregate(bars,I1),h4=aggregate(bars,I4),daily=dailyFrom4h(h4);
   coverage.push({pair,bars5m:bars.length,bars1h:h1.length,bars4h:h4.length,from:new Date(bars[0].timestamp).toISOString(),to:new Date(bars.at(-1).timestamp).toISOString()});
   for(const cost of [20,40])v29.get(cost).push(...runV29(pair,h4,daily,cost));
   for(const q of configs.filter(x=>x.costBps===20||x.costBps===40)){
     const t=runCounter(pair,bars,h1,h4,daily,q);
     all.get(JSON.stringify(q)).push(...t.map(x=>({...x,period:x.entryTime>=DEC?"DEC":x.entryTime>=NOV?"NOV":"PRIOR"})));
   }
 }
 if(coverage.length!==SYMBOLS.length)throw new Error("Incomplete symbol coverage: "+coverage.length+"/"+SYMBOLS.length);
 const summary=configs.map(q=>{
   const t=all.get(JSON.stringify(q))??[],closed=t.filter(x=>x.reason!=="END");
   return{...q,full:metrics(closed),preNov:metrics(closed.filter(x=>x.entryTime<NOV)),nov:metrics(closed.filter(x=>x.entryTime>=NOV&&x.entryTime<DEC)),dec:metrics(closed.filter(x=>x.entryTime>=DEC)),byMonth:split(closed),byDirection:{LONG:metrics(closed.filter(x=>x.dir==="LONG")),SHORT:metrics(closed.filter(x=>x.dir==="SHORT"))}};
 });
 const base=Object.fromEntries([20,40].map(cost=>{const t=v29.get(cost),cl=t.filter(x=>x.reason!=="END");return[String(cost),{full:metrics(cl),preNov:metrics(cl.filter(x=>x.entryTime<NOV)),nov:metrics(cl.filter(x=>x.entryTime>=NOV&&x.entryTime<DEC)),dec:metrics(cl.filter(x=>x.entryTime>=DEC)),byMonth:split(cl),trades:t}];}));
 const report={generatedAt:new Date().toISOString(),dataSource:"Binance Vision public spot 5m klines; Aug-Nov monthly and Dec 1-3 daily archives; 1H/4H aggregated from same 5m data.",coverage,methodology:{setup:"On completed 1H candle, countertrend to completed daily EMA8/21: sweep prior 24h or 48h extreme, close back across the level, close in reversal-side 35%-45% of candle range; require volume ratio against previous 24 hourly bars of 0x (none), 1.25x or 1.5x.",execution:"After 1H setup close, wait 30 or 60 minutes for 5m BOS of previous 3/6 bars, or 5m EMA8 reclaim with EMA8 slope aligned. Enter next 5m open.",risk:"Stop 0.15x 5m ATR beyond 1H sweep extreme; reject risk <0.5x or >3x 5m ATR. Targets 1.5R or 2R; timeout after 1h or 2h. Stop-first on ambiguous intrabar stop/target.",cost:"20 or 40 basis points round-trip deducted from trade PnL. R metrics net of cost divided by initial price risk.",comparison:"V29 replayed on the same spot candle set aggregated to 4H, matching completed daily EMA8/21, closed 4H Stoch RSI K thresholds, next 4H open, 2x 4H ATR stop and 5x ATR target.",periods:"Aug-Oct discovery/prior sample; Nov held-out validation; Dec 1-3 further forward validation. HYPE coverage begins 2026-09-24.",limitations:"Spot OHLCV not order-book data; stop-first conservative rule when both levels touched in same 5m bar; ignores slippage beyond fixed costs, funding, portfolio allocation and correlated simultaneous positions."},v29:base,summary,trades:Object.fromEntries(configs.map(q=>[JSON.stringify(q),all.get(JSON.stringify(q))??[]]))};
 fs.mkdirSync("artifacts",{recursive:true});fs.writeFileSync("artifacts/failed-auction-research.json",JSON.stringify(report,null,2));
 const compact={generatedAt:report.generatedAt,coverage,v29:Object.fromEntries([20,40].map(c=>[c,{full:base[c].full,nov:base[c].nov,dec:base[c].dec}])),top:summary.filter(x=>x.costBps===20).sort((a,b)=>(b.full.expectancyR??-999)-(a.full.expectancyR??-999)).slice(0,20)};
 fs.writeFileSync("artifacts/failed-auction-summary.json",JSON.stringify(compact,null,2));console.log("SUMMARY "+JSON.stringify(compact));
}
main().catch(e=>{console.error(e);process.exitCode=1;});
