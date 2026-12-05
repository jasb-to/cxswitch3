#!/usr/bin/env node
/**
 * Reversal-watch candidate comparison.
 * Read-only Binance public 4H spot OHLC; no credentials, no production imports.
 *
 * Compares fixed-rule reversal entry variants using next-4H-open fills,
 * 1.5 ATR stop, 1.5R target, 7-day max hold, stop-first OHLC ambiguity,
 * and 20/40 bps round-trip costs. Train: through 2026-10-31.
 * Holdout: 2026-11-01 through latest closed candle.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

const SYMBOLS=["BTCUSDT","ETHUSDT","SOLUSDT","HYPEUSDT","DOGEUSDT","LINKUSDT","ZECUSDT","VIRTUALUSDT","NEARUSDT","SUIUSDT"];
const I4=4*60*60*1000,DAY=24*60*60*1000,HOLD=42;\nconst TRAIN_END=Date.parse("2026-01-01T00:00:00Z"),RECENT=Date.parse("2026-11-01T00:00:00Z");
const FIRST_MONTH="2025-01",LAST_MONTH="2026-11",OOS=Date.parse("2026-11-01T00:00:00Z");
const COSTS=[20,40];
const mean=a=>a.length?a.reduce((x,y)=>x+y,0)/a.length:0;
const dataRows=[];
const monthRange=(first,last)=>{const out=[];let[y,m]=first.split("-").map(Number);const[ey,em]=last.split("-").map(Number);while(y<ey||(y===ey&&m<=em)){out.push(`${y}-${String(m).padStart(2,"0")}`);m++;if(m===13){m=1;y++;}}return out;};
async function pool(items,limit,fn){let next=0;await Promise.all(Array.from({length:Math.min(limit,items.length)},async()=>{while(true){const i=next++;if(i>=items.length)return;await fn(items[i],i);}}));}
async function appendArchive(url,tmp,file){
 const response=await fetch(url,{signal:AbortSignal.timeout(45000),headers:{"User-Agent":"CXSwitch-Reversal-Variants/1.0"}});
 if(response.status===404)return {missing:true};
 if(!response.ok)throw new Error(`HTTP ${response.status} ${url}`);
 const zip=path.join(tmp,file);fs.writeFileSync(zip,Buffer.from(await response.arrayBuffer()));
 const csv=execFileSync("unzip",["-p",zip],{encoding:"utf8",maxBuffer:80*1024*1024});
 for(const line of csv.trim().split(/\r?\n/)){const v=line.split(",");if(v.length<6)continue;let t=Number(v[0]);if(t>1e14)t/=1000;const c={timestamp:t,open:+v[1],high:+v[2],low:+v[3],close:+v[4],volume:+v[5]};if(Number.isFinite(t)&&[c.open,c.high,c.low,c.close,c.volume].every(Number.isFinite)&&c.close>0)dataRows.push(c);}
 fs.rmSync(zip,{force:true});return {missing:false};
}
async function load(symbol){
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),"cx-reversal-variants-")),stats=[];
 await pool(monthRange(FIRST_MONTH,LAST_MONTH),4,async month=>{const file=`${symbol}-4h-${month}.zip`,url=`https://data.binance.vision/data/spot/monthly/klines/${symbol}/4h/${file}`;try{stats.push({month,...await appendArchive(url,tmp,file)});}catch(e){stats.push({month,error:String(e).slice(0,160)});}});
 await pool(Array.from({length:4},(_,i)=>`2026-12-${String(i+1).padStart(2,"0")}`),2,async date=>{const file=`${symbol}-4h-${date}.zip`,url=`https://data.binance.vision/data/spot/daily/klines/${symbol}/4h/${file}`;try{stats.push({date,...await appendArchive(url,tmp,file)});}catch(e){stats.push({date,error:String(e).slice(0,160)});}});
 fs.rmSync(tmp,{recursive:true,force:true});
 dataRows.sort((a,b)=>a.timestamp-b.timestamp);const bars=[];for(const c of dataRows)if(!bars.length||c.timestamp!==bars.at(-1).timestamp)bars.push(c);
 const closed=bars.filter(c=>c.timestamp+I4<=Date.now());dataRows.length=0;
 if(closed.length<150)throw new Error(`Insufficient coverage ${symbol}: ${closed.length} bars`);
 return {bars:closed,coverage:{symbol,bars4h:closed.length,from:new Date(closed[0].timestamp).toISOString(),to:new Date(closed.at(-1).timestamp).toISOString(),monthsAvailable:stats.filter(x=>!x.missing&&!x.error).length,monthsMissing:stats.filter(x=>x.missing).length}};
}
function ema(a,p){if(!a.length)return[];const k=2/(p+1),out=[a[0]];for(let i=1;i<a.length;i++)out.push(a[i]*k+out[i-1]*(1-k));return out;}
function rsiSeries(a,p=14){if(a.length<p+1)return[];let g=0,l=0;for(let i=1;i<=p;i++){const d=a[i]-a[i-1];if(d>0)g+=d;else l-=d;}let ag=g/p,al=l/p;const out=[Math.round((al===0?100:100-100/(1+ag/al))*10)/10];for(let i=p+1;i<a.length;i++){const d=a[i]-a[i-1];ag=(ag*(p-1)+Math.max(d,0))/p;al=(al*(p-1)+Math.max(-d,0))/p;out.push(Math.round((al===0?100:100-100/(1+ag/al))*10)/10);}return out;}
function stochArrays(closes){
 const r=rsiSeries(closes),raw=[],k=Array(closes.length).fill(NaN),d=Array(closes.length).fill(NaN);
 for(let i=13;i<r.length;i++){const w=r.slice(i-13,i+1),lo=Math.min(...w),hi=Math.max(...w);raw.push(hi===lo?50:(r[i]-lo)/(hi-lo)*100);}
 const kv=[];for(let i=2;i<raw.length;i++){kv.push(mean(raw.slice(i-2,i+1)));const index=29+kv.length-1;k[index]=Math.round(kv.at(-1)*10)/10;}
 for(let i=2;i<kv.length;i++){const index=31+i-2;d[index]=Math.round(mean(kv.slice(i-2,i+1))*10)/10;}
 return{k,d};
}
function atrAt(bars,i,p=14){const trs=[];for(let j=Math.max(1,i-p+1);j<=i;j++){const c=bars[j],q=bars[j-1];trs.push(Math.max(c.high-c.low,Math.abs(c.high-q.close),Math.abs(c.low-q.close)));}return mean(trs);}
function dailyBiasArray(bars){
 const groups=new Map();for(const c of bars){const t=Math.floor(c.timestamp/DAY)*DAY;if(!groups.has(t))groups.set(t,[]);groups.get(t).push(c);}
 const daily=[...groups.entries()].filter(([,v])=>v.length===6&&v.every((c,i)=>c.timestamp===v[0].timestamp+i*I4)).map(([timestamp,v])=>({timestamp,close:v.at(-1).close}));
 const dc=daily.map(x=>x.close),e8=ema(dc,8),e21=ema(dc,21),bias=Array(bars.length).fill(null);
 let di=-1;
 for(let i=0;i<bars.length;i++){const closeTime=bars[i].timestamp+I4;while(di+1<daily.length&&daily[di+1].timestamp+DAY<=closeTime)di++;if(di>=21)bias[i]=e8[di]>e21[di]?"LONG":e8[di]<e21[di]?"SHORT":null;}
 return{bias,daily};
}
function featureArrays(bars){
 const c=bars.map(x=>x.close),e5=ema(c,5),e8=ema(c,8),e13=ema(c,13),st=stochArrays(c),daily=dailyBiasArray(bars);
 const breakUp=Array(c.length).fill(false),breakDown=Array(c.length).fill(false);
 for(let i=6;i<c.length;i++){const prior=bars.slice(i-6,i);breakUp[i]=c[i]>Math.max(...prior.map(x=>x.high));breakDown[i]=c[i]<Math.min(...prior.map(x=>x.low));}
 return{e5,e8,e13,k:st.k,d:st.d,dailyBias:daily.bias,dailyBars:daily.daily,breakUp,breakDown};
}
function signalAt(bars,f,i,direction,q,armed){
 if(q.baseline){
  if(q.entry==="DAILY_EMA_FLIP")return f.dailyBias[i]===direction&&f.dailyBias[i-1]!==direction;
  if(q.entry==="EMA5_13_CROSS_ONLY")return direction==="LONG"?f.e5[i-1]<=f.e13[i-1]&&f.e5[i]>f.e13[i]:f.e5[i-1]>=f.e13[i-1]&&f.e5[i]<f.e13[i];
  if(q.entry==="EMA8_CROSS_ONLY")return direction==="LONG"?bars[i-1].close<=f.e8[i-1]&&bars[i].close>f.e8[i]&&f.e8[i]>f.e8[i-1]:bars[i-1].close>=f.e8[i-1]&&bars[i].close<f.e8[i]&&f.e8[i]<f.e8[i-1];
  return false;
 }
 const k=f.k[i],pk=f.k[i-1],d=f.d[i],pd=f.d[i-1];
 if(!Number.isFinite(k)||!Number.isFinite(pk)||!Number.isFinite(d)||!Number.isFinite(pd))return false;
 // Reset must occur before the turn candle; do not count the current bar itself.
 const threshold=direction==="LONG"?q.reset:100-q.reset;
 let reset=false;for(let j=Math.max(0,i-q.lookback);j<i;j++){const v=f.k[j];if(Number.isFinite(v)&&(direction==="LONG"?v<=threshold:v>=threshold)){reset=true;break;}}
 if(!reset)return false;
 const momentum=q.momentum==="CROSS_D"
   ?(direction==="LONG"?pk<=pd&&k>d:pk>=pd&&k<d)
   :(direction==="LONG"?k>pk&&k>d:k<pk&&k<d);
 if(!momentum)return false;
 if(q.countertrend&&f.dailyBias[i]!== (direction==="LONG"?"SHORT":"LONG"))return false;
 if(q.entry==="STOCH_ONLY")return true;
 if(q.entry==="EMA8_ABOVE")return direction==="LONG"?bars[i].close>f.e8[i]&&f.e8[i]>f.e8[i-1]:bars[i].close<f.e8[i]&&f.e8[i]<f.e8[i-1];
 if(q.entry==="EMA8_CROSS")return direction==="LONG"?bars[i-1].close<=f.e8[i-1]&&bars[i].close>f.e8[i]&&f.e8[i]>f.e8[i-1]:bars[i-1].close>=f.e8[i-1]&&bars[i].close<f.e8[i]&&f.e8[i]<f.e8[i-1];
 if(q.entry==="EMA5_13_CROSS")return direction==="LONG"?f.e5[i-1]<=f.e13[i-1]&&f.e5[i]>f.e13[i]:f.e5[i-1]>=f.e13[i-1]&&f.e5[i]<f.e13[i];
 if(q.entry==="BREAK6")return direction==="LONG"?f.breakUp[i]:f.breakDown[i];
 return false;
}
function summarize(trades,costBps){
 const ordered=[...trades].sort((a,b)=>a.entryTime-b.entryTime);
 const rs=ordered.map(t=>t.netR-(costBps/100)/t.riskPct),wins=rs.filter(x=>x>0),losses=rs.filter(x=>x<0);
 const gw=wins.reduce((a,b)=>a+b,0),gl=-losses.reduce((a,b)=>a+b,0);let equity=0,peak=0,dd=0;
 for(const r of rs){equity+=r;peak=Math.max(peak,equity);dd=Math.max(dd,peak-equity);}
 return{trades:rs.length,winRatePct:rs.length?+(wins.length/rs.length*100).toFixed(1):null,expectancyR:rs.length?+mean(rs).toFixed(4):null,profitFactor:gl?+(gw/gl).toFixed(3):gw?"Infinity":null,netR:+rs.reduce((a,b)=>a+b,0).toFixed(2),tradeSequenceDrawdownR:+dd.toFixed(2),avgHoldHours:ordered.length?+mean(ordered.map(t=>t.holdBars*4)).toFixed(1):null};
}
function replayVariant(pair,bars,f,direction,q){
 const trades=[];let armed=true,position=null;
 for(let i=40;i<bars.length-1;i++){
  if(!q.baseline&&direction==="LONG"&&f.k[i]>=50)armed=true;
  if(!q.baseline&&direction==="SHORT"&&f.k[i]<=50)armed=true;
  let closedNow=false;
  if(position&&i>=position.entryIndex){
    const b=bars[i],sl=direction==="LONG"?b.low<=position.stop:b.high>=position.stop,tp=direction==="LONG"?b.high>=position.target:b.low<=position.target;
    let reason=null,exit=null;
    if(sl||tp){reason=sl?"STOP":"TARGET";exit=sl?position.stop:position.target;}
    else if(i-position.entryIndex+1>=HOLD){reason="TIME";exit=b.close;}
    if(reason){const grossPct=(direction==="LONG"?exit-position.entry:position.entry-exit)/position.entry*100;trades.push({pair,direction,signalTime:position.signalTime,entryTime:bars[position.entryIndex].timestamp,entry:position.entry,exit,reason,netR:grossPct/position.riskPct,riskPct:position.riskPct,holdBars:i-position.entryIndex+1});position=null;closedNow=true;}
  }
  if(position||closedNow||(!q.baseline&&!armed))continue;
  if(!signalAt(bars,f,i,direction,q,armed))continue;
  const volatility=atrAt(bars,i);if(!(volatility>0))continue;
  const entry=bars[i+1].open,risk=1.5*volatility,riskPct=risk/entry*100;
  if(!Number.isFinite(entry)||entry<=0||riskPct<=0)continue;
  position={signalTime:bars[i].timestamp+I4,entryIndex:i+1,entry,riskPct,
    stop:direction==="LONG"?entry-risk:entry+risk,
    target:direction==="LONG"?entry+2.25*volatility:entry-2.25*volatility};
  armed=false;
 }
 if(position){const b=bars.at(-1),exit=b.close,grossPct=(direction==="LONG"?exit-position.entry:position.entry-exit)/position.entry*100;trades.push({pair,direction,signalTime:position.signalTime,entryTime:bars[position.entryIndex].timestamp,entry:position.entry,exit,reason:"END",netR:grossPct/position.riskPct,riskPct:position.riskPct,holdBars:bars.length-1-position.entryIndex+1});}
 return trades;
}
function trainTest(trades,cost){
 const closed=trades.filter(t=>t.reason!=="END");
 const train=closed.filter(t=>t.entryTime<TRAIN_END);
 const holdout=closed.filter(t=>t.entryTime>=TRAIN_END);
 const recent=holdout.filter(t=>t.entryTime>=RECENT);
 const byQuarter={};
 for(const q of ["2025Q1","2025Q2","2025Q3","2025Q4","2026Q1","2026Q2","2026Q3","2026Q4"]){
  const [year,quarter]=[Number(q.slice(0,4)),Number(q.slice(5))];
  const start=Date.UTC(year,(quarter-1)*3,1),end=Date.UTC(year,quarter*3,1);
  byQuarter[q]=summarize(closed.filter(t=>t.entryTime>=start&&t.entryTime<end),cost);
 }
 return{train2025:summarize(train,cost),holdout2026:summarize(holdout,cost),recentNovDec2026:summarize(recent,cost),byQuarter,all:summarize(closed,cost)};
}
function makeConfigs(){
 const out=[];
 for(const reset of [20,25,30])for(const lookback of [3,5,6])for(const momentum of ["UP_AND_ABOVE_D","CROSS_D"])for(const entry of ["STOCH_ONLY","EMA8_ABOVE","EMA8_CROSS","EMA5_13_CROSS","BREAK6"])for(const countertrend of [false,true])
  out.push({reset,lookback,momentum,entry,countertrend,baseline:false});
 for(const entry of ["DAILY_EMA_FLIP","EMA5_13_CROSS_ONLY","EMA8_CROSS_ONLY"])
  out.push({reset:null,lookback:null,momentum:"BASELINE",entry,countertrend:false,baseline:true});
 return out;
}
async function main(){
 const configs=makeConfigs(),allResults=[],coverage=[];
 for(const symbol of SYMBOLS){
  const loaded=await load(symbol),bars=loaded.bars,f=featureArrays(bars);coverage.push(loaded.coverage);
  console.log(`LOADED ${symbol} ${bars.length} bars ${loaded.coverage.from} -> ${loaded.coverage.to}`);
  for(const direction of ["LONG","SHORT"]){
   for(const q of configs){
    const trades=replayVariant(symbol,bars,f,direction,q);
    allResults.push({pair:symbol,direction,...q,trades});
   }
  }
 }
 const results=[];
 for(const direction of ["LONG","SHORT"]){
  const dirResults=allResults.filter(x=>x.direction===direction);
  for(const cost of COSTS){
   const ranked=dirResults.map(x=>({config:{reset:x.reset,lookback:x.lookback,momentum:x.momentum,entry:x.entry,countertrend:x.countertrend,baseline:x.baseline},pair:x.pair,...trainTest(x.trades,cost)}));
   const grouped=new Map();
   for(const row of ranked){const key=JSON.stringify(row.config);if(!grouped.has(key))grouped.set(key,[]);grouped.get(key).push(row);}
   const summary=[...grouped.entries()].map(([key,rows])=>{
    const qConfig=JSON.parse(key);
    const merged=allResults.filter(x=>x.direction===direction&&JSON.stringify({reset:x.reset,lookback:x.lookback,momentum:x.momentum,entry:x.entry,countertrend:x.countertrend,baseline:x.baseline})===key).flatMap(x=>x.trades.filter(t=>t.reason!=="END"));
    const stats=trainTest(merged,cost);
    const perPair=allResults.filter(x=>x.direction===direction&&JSON.stringify({reset:x.reset,lookback:x.lookback,momentum:x.momentum,entry:x.entry,countertrend:x.countertrend,baseline:x.baseline})===key).map(x=>({pair:x.pair,...trainTest(x.trades,cost)}));
    return{config:qConfig,...stats,perPair};
   }).sort((a,b)=>(b.train2025.expectancyR??-999)-(a.train2025.expectancyR??-999));
   results.push({direction,costBps:cost,rankedByTrain:summary.slice(0,15),bottomByTrain:summary.slice(-5),
     currentPrototype:summary.find(x=>JSON.stringify(x.config)===JSON.stringify({reset:20,lookback:5,momentum:"UP_AND_ABOVE_D",entry:"EMA8_ABOVE",countertrend:false,baseline:false}))??null,
     baselineComparisons:summary.filter(x=>x.config.baseline)});
  }
 }
 const report={generatedAt:new Date().toISOString(),source:"Binance Vision public Spot 4H monthly and daily kline archives",
 methodology:{coverage:"2025-01 to latest closed 4H candle, Dec 4 2026 where available; HYPE/VIRTUAL shorter native listing coverage",
  train:"2025 calendar-year trades only; all configuration ranking is based solely on 2025",holdout:"2026-01-01 through latest closed 4H candle; no parameter selection on this period; November/December shown separately",
  fills:"Next 4H open following signal close; fixed 1.5x ATR(14) stop; 2.25x ATR target (1.5R); 42-bar/7-day maximum; stop-first where stop and target touched in same candle",
  costs:"20 and 40 round-trip basis points deducted from realised percentage return, then converted to R",
  duplication:"One open paper position per pair and direction/variant at a time; rearm only after Stoch K returns through 50; no overlapping positions within a variant",
  variants:"Reset levels 20/25/30; reset lookback 3/5/6 closed 4H bars; K rising and above D or fresh K/D cross; trigger STOCH_ONLY, EMA8_ABOVE, EMA8_CROSS, EMA5_13_CROSS, BREAK6; optional requirement that daily EMA8/21 is opposite the candidate direction. Baselines: completed daily EMA8/21 flip, 4H EMA5/13 cross, and price/EMA8 cross without Stoch reset.",
  limitation:"This is a signal-execution proxy, not an exchange fill simulation. Binance spot OHLC only; no funding, slippage beyond fixed costs, volume/liquidation/order-book confirmation or portfolio capital constraints. Trade-sequence drawdown is not a concurrent portfolio drawdown."},
 coverage,results};
 fs.mkdirSync("artifacts",{recursive:true});fs.writeFileSync("artifacts/reversal-watch-variant-comparison.json",JSON.stringify(report,null,2));
 console.log("VARIANT_SUMMARY",JSON.stringify(results.map(r=>({direction:r.direction,costBps:r.costBps,top:r.rankedByTrain.slice(0,8).map(x=>({config:x.config,train:x.train,holdout:x.holdout}))})),null,2));
}
main().catch(e=>{console.error(e);process.exitCode=1;});
