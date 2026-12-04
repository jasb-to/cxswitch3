#!/usr/bin/env node
/**
 * Research-only direct test of alternative V29 4H SHORT Stoch RSI thresholds.
 * Daily EMA8/21 must be SHORT; compare original K>80 pullback short with K<20/30/40/50 continuation shorts.
 * All other execution and risk rules are identical: next 4H open, 2x ATR stop, 5x ATR target.
 */
import fs from "node:fs";import os from "node:os";import path from "node:path";import{execFileSync}from"node:child_process";
const SYMBOLS=["BTCUSDT","ETHUSDT","SOLUSDT","HYPEUSDT","DOGEUSDT","LINKUSDT","ZECUSDT","VIRTUALUSDT","NEARUSDT","SUIUSDT"];
const MONTHS=[];for(let y=2025;y<=2026;y++)for(let m=1;m<=12;m++){const x=y+"-"+String(m).padStart(2,"0");if(x<="2026-11")MONTHS.push(x);}
const DEC_DAYS=["2026-12-01","2026-12-02","2026-12-03"];
const I5=300000,I4=14400000,DAY=86400000,NOV=Date.parse("2026-11-01T00:00:00Z"),DEC=Date.parse("2026-12-01T00:00:00Z");
const COSTS=[20,40],THRESHOLDS=[80,20,30,40,50];
const mean=a=>a.length?a.reduce((x,y)=>x+y,0)/a.length:0;
const ema=(a,p)=>{if(!a.length)return[];const k=2/(p+1),o=[a[0]];for(let i=1;i<a.length;i++)o.push(a[i]*k+o[i-1]*(1-k));return o;};
function rsiSeries(a,p=14){if(a.length<=p)return[];let g=0,l=0;for(let i=1;i<=p;i++){const d=a[i]-a[i-1];if(d>0)g+=d;else l-=d;}let ag=g/p,al=l/p,o=[al===0?100:100-100/(1+ag/al)];for(let i=p+1;i<a.length;i++){const d=a[i]-a[i-1];ag=(ag*(p-1)+Math.max(d,0))/p;al=(al*(p-1)+Math.max(-d,0))/p;o.push(al===0?100:100-100/(1+ag/al));}return o;}
function stochKSeries(a){const r=rsiSeries(a),raw=[];for(let i=13;i<r.length;i++){const w=r.slice(i-13,i+1),lo=Math.min(...w),hi=Math.max(...w);raw.push(hi===lo?50:(r[i]-lo)/(hi-lo)*100);}const k=[];for(let i=2;i<raw.length;i++)k.push(Math.round(mean(raw.slice(i-2,i+1))*10)/10);return k;}
function atr(b,p=14){const tr=[];for(let i=Math.max(1,b.length-p);i<b.length;i++){const x=b[i],q=b[i-1];tr.push(Math.max(x.high-x.low,Math.abs(x.high-q.close),Math.abs(x.low-q.close)));}return mean(tr);}
function pack(g,t){return{timestamp:t,open:g[0].open,high:Math.max(...g.map(x=>x.high)),low:Math.min(...g.map(x=>x.low)),close:g.at(-1).close,volume:g.reduce((s,x)=>s+x.volume,0)};}
function aggregate(b,interval){const out=[],n=interval/I5;let g=[],start=null;for(const x of b){const t=Math.floor(x.timestamp/interval)*interval;if(start!==null&&t!==start){if(g.length===n)out.push(pack(g,start));g=[];}if(start!==t)start=t;g.push(x);}if(g.length===n)out.push(pack(g,start));return out;}
function dailyFrom4h(b){const m=new Map();for(const x of b){const t=Math.floor(x.timestamp/DAY)*DAY;if(!m.has(t))m.set(t,[]);m.get(t).push(x);}return[...m.entries()].filter(([,v])=>v.length===6).map(([t,v])=>pack(v,t));}
function macroAt(d,time){const v=d.filter(x=>x.timestamp+DAY<=time);if(v.length<25)return null;const c=v.map(x=>x.close),a=ema(c,8).at(-1),b=ema(c,21).at(-1);return a>b?"LONG":a<b?"SHORT":null;}
function pct(dir,e,x){return(dir==="LONG"?x-e:e-x)/e*100;}
function metrics(t){
 const r=t.map(x=>x.netPct),risk=t.map(x=>Math.abs(x.entry-x.stop)/x.entry*100),rm=t.map((x,i)=>risk[i]>0?x.netPct/risk[i]:0),w=rm.filter(x=>x>0),l=rm.filter(x=>x<0),gw=w.reduce((a,b)=>a+b,0),gl=-l.reduce((a,b)=>a+b,0);
 return{trades:t.length,wins:w.length,losses:l.length,winRatePct:t.length?+(w.length/t.length*100).toFixed(2):null,expectancyPct:t.length?+mean(r).toFixed(4):null,expectancyR:t.length?+mean(rm).toFixed(4):null,pfR:gl?+(gw/gl).toFixed(3):gw?"Infinity":null,netR:+rm.reduce((a,b)=>a+b,0).toFixed(3),avgRiskPct:+mean(risk).toFixed(3),targets:t.filter(x=>x.reason==="TARGET").length,stops:t.filter(x=>x.reason==="STOP").length};
}
function runShort(pair,h4,daily,costBps,threshold){
 const out=[],ks=stochKSeries(h4.map(x=>x.close));let active=null;
 for(let i=30;i<h4.length-1;i++){
  const b=h4[i],closeTime=b.timestamp+I4;
  if(active){
   const sl=b.high>=active.stop,tp=b.low<=active.target;
   if(sl||tp){const exit=sl?active.stop:active.target,reason=sl?"STOP":"TARGET",gross=pct("SHORT",active.entry,exit);out.push({...active,exitTime:closeTime,exit,reason,grossPct:gross,netPct:gross-costBps/100,holdMin:(closeTime-active.entryTime)/60000});active=null;}
  }
  if(active)continue;
  const dir=macroAt(daily,closeTime),k=ks[i-29];
  const ready=dir==="SHORT"?(threshold===80?k>80:k<threshold):false;
  if(!ready)continue;
  const v=atr(h4.slice(i-14,i+1),14),entry=h4[i+1].open;if(!(v>0))continue;
  active={pair,mode:threshold===80?"PULLBACK_SHORT_K_GT_80":"CONTINUATION_SHORT_K_LT_"+threshold,threshold,dir:"SHORT",entryTime:h4[i+1].timestamp,entry,stop:entry+2*v,target:entry-5*v,setupTime:closeTime,entryIndex:i+1};
 }
 if(active){const b=h4.at(-1),gross=pct("SHORT",active.entry,b.close);out.push({...active,exitTime:b.timestamp+I4,exit:b.close,reason:"END",grossPct:gross,netPct:gross-costBps/100,holdMin:(b.timestamp+I4-active.entryTime)/60000});}
 return out;
}
async function append(url,file,tmp,rows){
 const zip=path.join(tmp,file),res=await fetch(url,{signal:AbortSignal.timeout(45000)});if(!res.ok)throw new Error("HTTP "+res.status);fs.writeFileSync(zip,Buffer.from(await res.arrayBuffer()));
 const csv=execFileSync("unzip",["-p",zip],{encoding:"utf8",maxBuffer:160*1024*1024});
 for(const line of csv.trim().split(/\r?\n/)){const v=line.split(",");if(v.length<6)continue;const t0=Number(v[0]),t=t0>1e14?t0/1000:t0;if(Number.isFinite(t))rows.push({timestamp:t,open:+v[1],high:+v[2],low:+v[3],close:+v[4],volume:+v[5]});}
}
async function load(symbol){
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),"v29-stoch-short-")),rows=[],monthCounts=new Map();
 for(const month of MONTHS){const file=symbol+"-5m-"+month+".zip",url="https://data.binance.vision/data/spot/monthly/klines/"+symbol+"/5m/"+file;try{await append(url,file,tmp,rows);}catch(e){console.log("MONTH_MISSING "+symbol+" "+month+" "+e.message);}}
 if(!rows.some(x=>new Date(x.timestamp).toISOString().slice(0,7)==="2026-11")){
  for(let start=1;start<=30;start+=5){const days=Array.from({length:Math.min(5,31-start)},(_,j)=>start+j);await Promise.all(days.map(async day=>{const date="2026-11-"+String(day).padStart(2,"0"),f=symbol+"-5m-"+date+".zip",u="https://data.binance.vision/data/spot/daily/klines/"+symbol+"/5m/"+f;try{await append(u,f,tmp,rows);}catch(e){console.log("NOV_DAY_MISSING "+symbol+" "+date+" "+e.message);}}));}
 }
 for(const date of DEC_DAYS){const f=symbol+"-5m-"+date+".zip",u="https://data.binance.vision/data/spot/daily/klines/"+symbol+"/5m/"+f;try{await append(u,f,tmp,rows);}catch(e){console.log("DEC_DAY_MISSING "+symbol+" "+date+" "+e.message);}}
 fs.rmSync(tmp,{recursive:true,force:true});rows.sort((a,b)=>a.timestamp-b.timestamp);const dedup=rows.filter((x,i)=>i===0||x.timestamp!==rows[i-1].timestamp),usable=dedup.filter(x=>x.timestamp+I5<=Date.now()-2*I5);
 for(const x of usable){const m=new Date(x.timestamp).toISOString().slice(0,7);monthCounts.set(m,(monthCounts.get(m)||0)+1);}
 const months=[...monthCounts.keys()].sort(),first=months[0];for(const m of MONTHS.filter(x=>x>first&&x<="2026-10"))if((monthCounts.get(m)||0)<3000)throw new Error("Missing month "+symbol+" "+m);
 const dayCount=d=>usable.filter(x=>new Date(x.timestamp).toISOString().slice(0,10)===d).length;
 const nov=Array.from({length:30},(_,i)=>"2026-11-"+String(i+1).padStart(2,"0")).filter(d=>dayCount(d)>=250).length,dec=DEC_DAYS.filter(d=>dayCount(d)>=250).length;
 if(nov<29||dec<2||usable.length<10000)throw new Error("Insufficient coverage "+symbol+" bars="+usable.length+" Nov="+nov+" Dec="+dec);
 console.log("COVERAGE "+symbol+" bars5m="+usable.length+" "+months[0]+".."+months.at(-1)+" Nov="+nov+"/30 Dec="+dec+"/3");return usable;
}
function quarter(t){const m=new Map();for(const x of t){const d=new Date(x.entryTime),k=d.getUTCFullYear()+"Q"+(Math.floor(d.getUTCMonth()/3)+1);if(!m.has(k))m.set(k,[]);m.get(k).push(x);}return Object.fromEntries([...m.entries()].sort().map(([k,v])=>[k,metrics(v.filter(x=>x.reason!=="END"))]));}
function byMonth(t){const m=new Map();for(const x of t){const k=new Date(x.entryTime).toISOString().slice(0,7);if(!m.has(k))m.set(k,[]);m.get(k).push(x);}return Object.fromEntries([...m.entries()].sort().map(([k,v])=>[k,metrics(v.filter(x=>x.reason!=="END"))]));}
async function main(){
 const trades=new Map(THRESHOLDS.flatMap(th=>COSTS.map(cost=>[th+":"+cost,[]]))),coverage=[];
 for(const pair of SYMBOLS){
  const bars=await load(pair),h4=aggregate(bars,I4),daily=dailyFrom4h(h4);if(h4.length<200)throw new Error("Insufficient 4h bars "+pair);
  coverage.push({pair,bars5m:bars.length,bars4h:h4.length,from:new Date(bars[0].timestamp).toISOString(),to:new Date(bars.at(-1).timestamp).toISOString()});
  for(const th of THRESHOLDS)for(const cost of COSTS)trades.get(th+":"+cost).push(...runShort(pair,h4,daily,cost,th));
  console.log("REPLAY "+pair+" 4h="+h4.length);
 }
 const summary=[];
 for(const th of THRESHOLDS)for(const cost of COSTS){
  const t=trades.get(th+":"+cost),closed=t.filter(x=>x.reason!=="END"),periods={
   "2025":closed.filter(x=>new Date(x.entryTime).getUTCFullYear()===2025),
   "2026JanOct":closed.filter(x=>x.entryTime<Date.parse("2026-11-01T00:00:00Z")&&new Date(x.entryTime).getUTCFullYear()===2026),
   "2026Nov":closed.filter(x=>x.entryTime>=NOV&&x.entryTime<DEC),
   "2026Dec1to3":closed.filter(x=>x.entryTime>=DEC)
  };
  summary.push({threshold:th,mode:th===80?"PULLBACK_SHORT_K_GT_80":"CONTINUATION_SHORT_K_LT_"+th,costBps:cost,full:metrics(closed),periods:Object.fromEntries(Object.entries(periods).map(([k,v])=>[k,metrics(v)])),byQuarter:quarter(closed),byMonth:byMonth(closed),byPair:Object.fromEntries(SYMBOLS.map(p=>[p,metrics(closed.filter(x=>x.pair===p))]))});
 }
 const report={generatedAt:new Date().toISOString(),dataSource:"Binance Vision spot 5m klines 2025-01 through 2026-12-03, aggregated to UTC 4H; same 10-pair universe.",methodology:{
  macro:"Completed daily UTC EMA8/21 must be SHORT.",
  comparison:"Original V29 short rule K>80 vs alternative continuation triggers K<20, K<30, K<40 and K<50. No long trades are included; this isolates short entry threshold only.",
  execution:"Closed 4H Stoch RSI computed on completed candles; signal at 4H close; enter next 4H open.",
  risk:"Exact V29 fixed risk rules retained: stop 2x 4H ATR(14), target 5x 4H ATR(14), no timeout or partial scale-out. One active position per pair.",
  costs:"20 or 40 bps round-trip.",
  limitations:"Historical Binance spot data; not Kraken production feed. Per-trade expectancy, no portfolio cap, funding, intrabar MTM or slippage beyond fixed costs."
 },coverage,summary,trades:Object.fromEntries([...trades.entries()])};
 fs.mkdirSync("artifacts",{recursive:true});fs.writeFileSync("artifacts/v29-short-stoch-thresholds.json",JSON.stringify(report,null,2));
 const compact={generatedAt:report.generatedAt,coverage,summary};
 fs.writeFileSync("artifacts/v29-short-stoch-thresholds-summary.json",JSON.stringify(compact,null,2));console.log("SUMMARY "+JSON.stringify(compact));
}
main().catch(e=>{console.error(e);process.exitCode=1;});
