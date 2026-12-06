#!/usr/bin/env node
/**
 * Full, symmetric reversal entry matrix. Research-only; Binance public spot OHLC.
 * Every strategy uses identical next-4H-open fills, 1.5 ATR stop, 2.25 ATR
 * target (1.5R), 42-bar time stop, stop-first same-candle handling and 20/40bp
 * round-trip costs. Train 2021-24; untouched holdout 2025-12/04/2026.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { detectChochEvents } from "../lib/choch-reversal-research.mjs";

const SYMBOLS=["BTCUSDT","ETHUSDT","SOLUSDT","DOGEUSDT","LINKUSDT","ZECUSDT","NEARUSDT","SUIUSDT","VIRTUALUSDT","HYPEUSDT"];
const I4=14400000, DAY=86400000, HOLD=42;
const FIRST="2021-01", LAST="2026-11", TRAIN_END=Date.parse("2025-01-01T00:00:00Z");
const COSTS=[20,40];
const mean=a=>a.length?a.reduce((x,y)=>x+y,0)/a.length:0;
const monthRange=(a,b)=>{const o=[];let[y,m]=a.split("-").map(Number);const[ey,em]=b.split("-").map(Number);while(y<ey||(y===ey&&m<=em)){o.push(y+"-"+String(m).padStart(2,"0"));m++;if(m===13){m=1;y++;}}return o;};
async function pool(xs,n,fn){let next=0;await Promise.all(Array.from({length:Math.min(n,xs.length)},async()=>{while(true){const i=next++;if(i>=xs.length)return;await fn(xs[i]);}}));}
async function load(symbol){
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),"cx-full-matrix-")),rows=[],stats=[];
 async function archive(file,url){const res=await fetch(url,{signal:AbortSignal.timeout(45000)});if(res.status===404)return {missing:true};if(!res.ok)throw Error("HTTP "+res.status);const z=path.join(tmp,file);fs.writeFileSync(z,Buffer.from(await res.arrayBuffer()));const csv=execFileSync("unzip",["-p",z],{encoding:"utf8",maxBuffer:100*1024*1024});for(const line of csv.trim().split(/\r?\n/)){const v=line.split(",");if(v.length<6)continue;let t=+v[0];if(t>1e14)t/=1000;const c={timestamp:t,open:+v[1],high:+v[2],low:+v[3],close:+v[4],volume:+v[5]};if(Number.isFinite(t)&&[c.open,c.high,c.low,c.close,c.volume].every(Number.isFinite)&&c.close>0&&c.high>=c.low)rows.push(c);}fs.rmSync(z,{force:true});return {missing:false};}
 await pool(monthRange(FIRST,LAST),4,async m=>{const f=symbol+"-4h-"+m+".zip",u="https://data.binance.vision/data/spot/monthly/klines/"+symbol+"/4h/"+f;try{stats.push({m,...await archive(f,u)});}catch(e){stats.push({m,error:String(e).slice(0,120)});}});
 await pool(["2026-12-01","2026-12-02","2026-12-03","2026-12-04"],2,async d=>{const f=symbol+"-4h-"+d+".zip",u="https://data.binance.vision/data/spot/daily/klines/"+symbol+"/4h/"+f;try{stats.push({d,...await archive(f,u)});}catch(e){stats.push({d,error:String(e).slice(0,120)});}});
 fs.rmSync(tmp,{recursive:true,force:true});rows.sort((a,b)=>a.timestamp-b.timestamp);const bars=[];for(const c of rows)if(!bars.length||bars.at(-1).timestamp!==c.timestamp)bars.push(c);
 const closed=bars.filter(c=>c.timestamp+I4<=Date.now());if(closed.length<150)throw Error("Insufficient 4H history for "+symbol+": "+closed.length);
 return {bars:closed,coverage:{symbol,bars:closed.length,from:new Date(closed[0].timestamp).toISOString(),to:new Date(closed.at(-1).timestamp).toISOString(),monthsAvailable:stats.filter(x=>!x.missing&&!x.error).length,monthsMissing:stats.filter(x=>x.missing).length,errors:stats.filter(x=>x.error).slice(0,3)}};
}
function ema(a,p){if(a.length<p)return[];const k=2/(p+1),o=[mean(a.slice(0,p))];for(let i=p;i<a.length;i++)o.push(a[i]*k+o.at(-1)*(1-k));const full=Array(p-1).fill(null).concat(o);return full;}
function rsi(closes,p=14){const o=Array(closes.length).fill(null);if(closes.length<=p)return o;let g=0,l=0;for(let i=1;i<=p;i++){const d=closes[i]-closes[i-1];if(d>0)g+=d;else l-=d;}let ag=g/p,al=l/p;o[p]=al===0?100:100-100/(1+ag/al);for(let i=p+1;i<closes.length;i++){const d=closes[i]-closes[i-1];ag=(ag*(p-1)+Math.max(d,0))/p;al=(al*(p-1)+Math.max(-d,0))/p;o[i]=al===0?100:100-100/(1+ag/al);}return o;}
function stoch(closes){const r=rsi(closes),raw=Array(closes.length).fill(null),k=Array(closes.length).fill(null),d=Array(closes.length).fill(null);for(let i=27;i<r.length;i++){const w=r.slice(i-13,i+1);if(w.every(Number.isFinite)){const lo=Math.min(...w),hi=Math.max(...w);raw[i]=hi===lo?50:(r[i]-lo)/(hi-lo)*100;}}for(let i=29;i<raw.length;i++){const w=raw.slice(i-2,i+1);if(w.every(Number.isFinite))k[i]=Math.round(mean(w)*10)/10;}for(let i=31;i<k.length;i++){const w=k.slice(i-2,i+1);if(w.every(Number.isFinite))d[i]=Math.round(mean(w)*10)/10;}return{k,d};}
function atr(bars,i,p=14){const a=[];for(let j=Math.max(1,i-p+1);j<=i;j++){const c=bars[j],q=bars[j-1];a.push(Math.max(c.high-c.low,Math.abs(c.high-q.close),Math.abs(c.low-q.close)));}return mean(a);}
function buildSignals(bars){
 const closes=bars.map(x=>x.close),e5=ema(closes,5),e13=ema(closes,13),st=stoch(closes);
 const events=detectChochEvents(bars,{left:2,right:2,breakBufferAtr:0});
 const choch=new Map();for(const e of events)if(e.macdContraction){if(!choch.has(e.index))choch.set(e.index,{});choch.get(e.index)[e.direction]=true;}
 const signals={CHOCH_MACD:{LONG:[],SHORT:[]},EMA5_13_ONLY:{LONG:[],SHORT:[]},STOCH_KD_ONLY:{LONG:[],SHORT:[]},CHOCH_MACD_EMA5_13:{LONG:[],SHORT:[]},CHOCH_MACD_STOCH_KD:{LONG:[],SHORT:[]},ALL_THREE:{LONG:[],SHORT:[]}};
 for(let i=40;i<bars.length-1;i++){
  const crossLong=e5[i-1]!==null&&e13[i-1]!==null&&e5[i]!==null&&e13[i]!==null&&e5[i-1]<=e13[i-1]&&e5[i]>e13[i];
  const crossShort=e5[i-1]!==null&&e13[i-1]!==null&&e5[i]!==null&&e13[i]!==null&&e5[i-1]>=e13[i-1]&&e5[i]<e13[i];
  const k=st.k[i],pk=st.k[i-1],d=st.d[i],pd=st.d[i-1];
  const resetLong=st.k.slice(Math.max(0,i-5),i).some(x=>Number.isFinite(x)&&x<=20);
  const resetShort=st.k.slice(Math.max(0,i-5),i).some(x=>Number.isFinite(x)&&x>=80);
  const stLong=resetLong&&[k,pk,d,pd].every(Number.isFinite)&&pk<=pd&&k>d&&k>pk;
  const stShort=resetShort&&[k,pk,d,pd].every(Number.isFinite)&&pk>=pd&&k<d&&k<pk;
  for(const dir of ["LONG","SHORT"]){
   const c=!!choch.get(i)?.[dir],e=dir==="LONG"?crossLong:crossShort,s=dir==="LONG"?stLong:stShort;
   const yes={CHOCH_MACD:c,EMA5_13_ONLY:e,STOCH_KD_ONLY:s,CHOCH_MACD_EMA5_13:c&&e,CHOCH_MACD_STOCH_KD:c&&s,ALL_THREE:c&&e&&s};
   for(const [name,ok] of Object.entries(yes))if(ok)signals[name][dir].push(i);
  }
 }
 return signals;
}
function replay(pair,bars,signalIndices,direction){
 const trades=[];let pos=null;
 for(let i=40;i<bars.length-1;i++){
  const b=bars[i];let closed=false;
  if(pos&&i>=pos.entryIndex){
   const sl=direction==="LONG"?b.low<=pos.stop:b.high>=pos.stop;
   const tp=direction==="LONG"?b.high>=pos.target:b.low<=pos.target;
   let reason=null,exit=null;
   if(sl||tp){reason=sl?"STOP":"TARGET";exit=sl?pos.stop:pos.target;}
   else if(i-pos.entryIndex+1>=HOLD){reason="TIME";exit=b.close;}
   if(reason){const grossR=(direction==="LONG"?exit-pos.entry:pos.entry-exit)/pos.risk;trades.push({pair,direction,signalTime:pos.signalTime,entryTime:bars[pos.entryIndex].timestamp,reason,grossR,riskPct:pos.risk/pos.entry*100,holdBars:i-pos.entryIndex+1});pos=null;closed=true;}
  }
  if(pos||closed||!signalIndices.includes(i))continue;
  const a=atr(bars,i),entry=bars[i+1].open,risk=1.5*a;if(!(a>0&&entry>0&&risk>0))continue;
  pos={entryIndex:i+1,entry,risk,stop:direction==="LONG"?entry-risk:entry+risk,target:direction==="LONG"?entry+2.25*a:entry-2.25*a,signalTime:bars[i].timestamp+I4};
 }
 if(pos){const last=bars.at(-1),grossR=(direction==="LONG"?last.close-pos.entry:pos.entry-last.close)/pos.risk;trades.push({pair,direction,signalTime:pos.signalTime,entryTime:bars[pos.entryIndex].timestamp,reason:"END",grossR,riskPct:pos.risk/pos.entry*100,holdBars:bars.length-1-pos.entryIndex+1});}
 return trades;
}
function stats(ts,cost){const closed=ts.filter(t=>t.reason!=="END").sort((a,b)=>a.entryTime-b.entryTime),rs=closed.map(t=>t.grossR-(cost/100)/t.riskPct),w=rs.filter(x=>x>0),l=rs.filter(x=>x<0),gw=w.reduce((a,b)=>a+b,0),gl=-l.reduce((a,b)=>a+b,0);let eq=0,peak=0,dd=0;for(const x of rs){eq+=x;peak=Math.max(peak,eq);dd=Math.max(dd,peak-eq);}return{trades:rs.length,wins:w.length,winRatePct:rs.length?+(w.length/rs.length*100).toFixed(1):null,expectancyR:rs.length?+mean(rs).toFixed(4):null,profitFactor:gl?+(gw/gl).toFixed(3):gw?"Infinity":null,netR:+rs.reduce((a,b)=>a+b,0).toFixed(2),sequenceDrawdownR:+dd.toFixed(2),avgHoldHours:closed.length?+mean(closed.map(t=>t.holdBars*4)).toFixed(1):null};}
async function main(){
 const names=["CHOCH_MACD","EMA5_13_ONLY","STOCH_KD_ONLY","CHOCH_MACD_EMA5_13","CHOCH_MACD_STOCH_KD","ALL_THREE"],all=[],coverage=[];
 for(const symbol of SYMBOLS){const loaded=await load(symbol),bars=loaded.bars;coverage.push(loaded.coverage);console.log("DATA",symbol,bars.length,loaded.coverage.from,loaded.coverage.to);const signals=buildSignals(bars);for(const name of names)for(const dir of ["LONG","SHORT"]){const trades=replay(symbol,bars,signals[name][dir],dir).map(t=>({...t,strategy:name}));all.push(...trades);}}
 const results=[];
 for(const cost of COSTS)for(const dir of ["LONG","SHORT"])for(const name of names){const ts=all.filter(t=>t.strategy===name&&t.direction===dir);const train=ts.filter(t=>t.entryTime<TRAIN_END),hold=ts.filter(t=>t.entryTime>=TRAIN_END);results.push({strategy:name,direction:dir,costBps:cost,all:stats(ts,cost),train2021_24:stats(train,cost),holdout2025_26:stats(hold,cost),recent2026Q4:stats(hold.filter(t=>t.entryTime>=Date.parse("2026-10-01T00:00:00Z")),cost),perPair:Object.fromEntries(SYMBOLS.map(s=>[s,stats(hold.filter(t=>t.pair===s),cost)]))});}
 const report={generatedAt:new Date().toISOString(),source:"Binance Vision public Spot 4H monthly/daily klines",coverage,methodology:{universe:SYMBOLS,training:"2021-01-01 to 2024-12-31 UTC",holdout:"2025-01-01 to latest closed candle available (Dec 4, 2026)",entries:"All detectors use completed 4H candles only. CHoCH is strict 2-left/2-right swing structure and MACD histogram contraction for three prior candles. EMA trigger is fresh 4H EMA5/13 cross. Stoch trigger is K/D cross after K<=20 (LONG) or K>=80 (SHORT) within previous five closed candles.",combination:"Combined strategies require the component triggers on the same closed 4H candle; this is deliberately strict and will expose signal scarcity.",execution:"Next 4H open; 1.5x signal-candle ATR14 stop; 2.25x ATR target (1.5R); 42-bar maximum; stop-first if both stop and target touched; one position per pair/strategy/direction; no re-entry while open.",costs:"20 and 40 bps round trip deducted and converted to R using each trade's initial risk.",limitations:"Spot OHLC proxy, not exchange fills; no funding, spread beyond fixed costs, order-book/liquidation data or portfolio concurrency. Open end-of-data positions excluded from closed-trade statistics."},results};
 fs.mkdirSync("artifacts",{recursive:true});fs.writeFileSync("artifacts/full-reversal-matrix.json",JSON.stringify(report,null,2));console.log("FULL_MATRIX_SUMMARY",JSON.stringify(results.map(x=>({strategy:x.strategy,direction:x.direction,costBps:x.costBps,train:x.train2021_24,holdout:x.holdout2025_26,recent:x.recent2026Q4})),null,2));
}
main().catch(e=>{console.error(e);process.exitCode=1;});
