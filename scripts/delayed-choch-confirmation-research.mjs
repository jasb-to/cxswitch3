#!/usr/bin/env node
/**
 * Research-only delayed CHoCH confirmation matrix.
 * Binance spot 4H; completed candles only; next-open fills.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import { detectChochEvents, macdHistogram } from "../lib/choch-reversal-research.mjs";

const SYMBOLS=["BTCUSDT","ETHUSDT","SOLUSDT","DOGEUSDT","LINKUSDT","ZECUSDT","NEARUSDT","SUIUSDT","VIRTUALUSDT","HYPEUSDT"];
const I4=14400000, DAY=86400000, HOLD=42, TRAIN_END=Date.parse("2025-01-01T00:00:00Z"), Q4=Date.parse("2026-10-01T00:00:00Z");
const COSTS=[20,40], WINDOWS=[0,1,2,3], EXIT_MODES=[{name:"1.5ATR_2.25ATR",stop:1.5,target:2.25},{name:"1ATR_2ATR",stop:1,target:2}];
const mean=a=>a.length?a.reduce((x,y)=>x+y,0)/a.length:0;
const months=(a,b)=>{const o=[];let[y,m]=a.split("-").map(Number);const[ey,em]=b.split("-").map(Number);while(y<ey||(y===ey&&m<=em)){o.push(y+"-"+String(m).padStart(2,"0"));m++;if(m===13){m=1;y++;}}return o;};
async function pool(xs,n,fn){let next=0;await Promise.all(Array.from({length:Math.min(n,xs.length)},async()=>{while(true){const i=next++;if(i>=xs.length)return;await fn(xs[i]);}}));}
async function load(symbol){
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),"cx-delayed-")),rows=[],status=[];
 async function archive(file,url){const res=await fetch(url,{signal:AbortSignal.timeout(45000)});if(res.status===404)return{missing:true};if(!res.ok)throw Error("HTTP "+res.status);const z=path.join(tmp,file);fs.writeFileSync(z,Buffer.from(await res.arrayBuffer()));const csv=execFileSync("unzip",["-p",z],{encoding:"utf8",maxBuffer:100*1024*1024});for(const line of csv.trim().split(/\r?\n/)){const v=line.split(",");if(v.length<6)continue;let t=+v[0];if(t>1e14)t/=1000;const c={timestamp:t,open:+v[1],high:+v[2],low:+v[3],close:+v[4],volume:+v[5]};if(Number.isFinite(t)&&[c.open,c.high,c.low,c.close,c.volume].every(Number.isFinite)&&c.close>0&&c.high>=c.low)rows.push(c);}fs.rmSync(z,{force:true});return{missing:false};}
 await pool(months("2021-01","2026-11"),4,async m=>{const f=symbol+"-4h-"+m+".zip",u="https://data.binance.vision/data/spot/monthly/klines/"+symbol+"/4h/"+f;try{status.push({m,...await archive(f,u)});}catch(e){status.push({m,error:String(e).slice(0,120)});}});
 await pool(["2026-12-01","2026-12-02","2026-12-03","2026-12-04"],2,async d=>{const f=symbol+"-4h-"+d+".zip",u="https://data.binance.vision/data/spot/daily/klines/"+symbol+"/4h/"+f;try{status.push({d,...await archive(f,u)});}catch(e){status.push({d,error:String(e).slice(0,120)});}});
 fs.rmSync(tmp,{recursive:true,force:true});rows.sort((a,b)=>a.timestamp-b.timestamp);const bars=[];for(const c of rows)if(!bars.length||bars.at(-1).timestamp!==c.timestamp)bars.push(c);
 const closed=bars.filter(c=>c.timestamp+I4<=Date.now());if(closed.length<150)throw Error("Insufficient bars "+symbol);
 const canonical=closed.map(c=>[c.timestamp,c.open,c.high,c.low,c.close,c.volume].join(",")).join("\n");
 return{bars:closed,coverage:{symbol,bars:closed.length,from:new Date(closed[0].timestamp).toISOString(),to:new Date(closed.at(-1).timestamp).toISOString(),sha256:crypto.createHash("sha256").update(canonical).digest("hex"),monthsAvailable:status.filter(x=>!x.missing&&!x.error).length,monthsMissing:status.filter(x=>x.missing).length,errors:status.filter(x=>x.error).slice(0,3)}};
}
function ema(a,p){if(a.length<p)return Array(a.length).fill(null);const o=Array(a.length).fill(null),k=2/(p+1);let v=mean(a.slice(0,p));o[p-1]=v;for(let i=p;i<a.length;i++){v=a[i]*k+v*(1-k);o[i]=v;}return o;}
function atr(b,i,p=14){const x=[];for(let j=Math.max(1,i-p+1);j<=i;j++){const c=b[j],q=b[j-1];x.push(Math.max(c.high-c.low,Math.abs(c.high-q.close),Math.abs(c.low-q.close)));}return x.length?mean(x):null;}
function median(a){if(!a.length)return null;const x=[...a].sort((a,b)=>a-b);return x[Math.floor(x.length/2)];}
function dailyBars(bars){const m=new Map();for(const b of bars){const t=Math.floor(b.timestamp/DAY)*DAY;let d=m.get(t);if(!d){d={timestamp:t,open:b.open,high:b.high,low:b.low,close:b.close,volume:b.volume};m.set(t,d);}else{d.high=Math.max(d.high,b.high);d.low=Math.min(d.low,b.low);d.close=b.close;d.volume+=b.volume;}}return [...m.values()].sort((a,b)=>a.timestamp-b.timestamp);}
function dailyLabels(bars){
 const d=dailyBars(bars);while(d.length&&d.at(-1).timestamp+DAY>bars.at(-1).timestamp+I4)d.pop();const c=d.map(x=>x.close),e8=ema(c,8),e21=ema(c,21),cross={LONG:[],SHORT:[]},swing={LONG:[],SHORT:[]};
 for(let i=1;i<d.length;i++){if(e8[i-1]!=null&&e21[i-1]!=null&&e8[i]!=null&&e21[i]!=null){if(e8[i-1]<=e21[i-1]&&e8[i]>e21[i])cross.LONG.push(d[i].timestamp+DAY);if(e8[i-1]>=e21[i-1]&&e8[i]<e21[i])cross.SHORT.push(d[i].timestamp+DAY);}}
 // Independent daily swing label: 3L/3R pivot, then close through the prior 10-day opposite range.
 for(let i=13;i<d.length-3;i++){
  const ph=[i-3,i-2,i-1,i+1,i+2,i+3].every(j=>d[j].high<d[i].high);
  const pl=[i-3,i-2,i-1,i+1,i+2,i+3].every(j=>d[j].low>d[i].low);
  if(ph){const level=Math.min(...d.slice(Math.max(0,i-9),i+1).map(x=>x.low));for(let j=i+4;j<d.length;j++)if(d[j].close<level){swing.SHORT.push(d[j].timestamp+DAY);break;}}
  if(pl){const level=Math.max(...d.slice(Math.max(0,i-9),i+1).map(x=>x.high));for(let j=i+4;j<d.length;j++)if(d[j].close>level){swing.LONG.push(d[j].timestamp+DAY);break;}}
 }
 return{cross,swing};
}
function firstAfter(xs,t){let lo=0,hi=xs.length;while(lo<hi){const m=(lo+hi)>>1;if(xs[m]<t)lo=m+1;else hi=m;}return xs[lo]??null;}
function makeCandidates(bars){
 const n=bars.length,cl=bars.map(x=>x.close),vol=bars.map(x=>x.volume),e5=ema(cl,5),e13=ema(cl,13),hist=macdHistogram(cl),events=detectChochEvents(bars,{left:2,right:2,breakBufferAtr:0});
 const cross={LONG:Array(n).fill(false),SHORT:Array(n).fill(false)},aligned={LONG:Array(n).fill(false),SHORT:Array(n).fill(false)},volumeOK=Array(n).fill(false),atrExpansion=Array(n).fill(false);
 for(let i=40;i<n;i++){
  cross.LONG[i]=e5[i-1]!=null&&e13[i-1]!=null&&e5[i]!=null&&e13[i]!=null&&e5[i-1]<=e13[i-1]&&e5[i]>e13[i];
  cross.SHORT[i]=e5[i-1]!=null&&e13[i-1]!=null&&e5[i]!=null&&e13[i]!=null&&e5[i-1]>=e13[i-1]&&e5[i]<e13[i];
  aligned.LONG[i]=e5[i]!=null&&e13[i]!=null&&e5[i]>e13[i];
  aligned.SHORT[i]=e5[i]!=null&&e13[i]!=null&&e5[i]<e13[i];
  const vm=median(vol.slice(i-20,i));volumeOK[i]=vm>0&&vol[i]>=1.5*vm;
  const ranges=bars.slice(i-20,i).map(x=>x.high-x.low),rm=median(ranges);atrExpansion[i]=rm>0&&(bars[i].high-bars[i].low)>=1.5*rm;
 }
 const out={};const add=(name,dir,idx,meta={})=>{if(idx>=40&&idx<n-1){(out[name]??=[]).push({pair:null,direction:dir,index:idx,signalTime:bars[idx].timestamp+I4,...meta});}};
 for(let i=41;i<n-1;i++){const sn=aligned.SHORT[i]&&e5[i]<e5[i-1]&&e13[i]<e13[i-1],sp=aligned.SHORT[i-1]&&e5[i-1]<e5[i-2]&&e13[i-1]<e13[i-2];const ln=aligned.LONG[i]&&e5[i]>e5[i-1]&&e13[i]>e13[i-1],lp=aligned.LONG[i-1]&&e5[i-1]>e5[i-2]&&e13[i-1]>e13[i-2];if(sn&&!sp)add("EMA5_13_SLOPE_ALIGNMENT","SHORT",i);if(ln&&!lp)add("EMA5_13_SLOPE_ALIGNMENT","LONG",i);}
 for(const w of WINDOWS){for(const dir of ["SHORT","LONG"]){const name="CHOCH_MACD_EMA_CROSS_W"+w;for(const e of events){if(e.direction!==dir||!e.macdContraction)continue;let ix=null;for(let j=e.index;j<=Math.min(n-2,e.index+w);j++)if(cross[dir][j]){ix=j;break;}if(ix!==null)add(name,dir,ix,{chochIndex:e.index,structureKey:e.structureKey,confirmLag:ix-e.index});}}
 }
 for(const dir of ["SHORT","LONG"]){
  for(const e of events){if(e.direction===dir){add("CHOCH_ONLY",dir,e.index,{chochIndex:e.index,structureKey:e.structureKey});if(e.macdContraction)add("CHOCH_MACD_ONLY",dir,e.index,{chochIndex:e.index,structureKey:e.structureKey});}}
  for(let i=40;i<n-1;i++)if(cross[dir][i])add("EMA5_13_CROSS_ONLY",dir,i);
  // Histogram peak/trough turn while still on the old-trend side of zero.
  for(let i=42;i<n-1;i++){if(dir==="SHORT"&&hist[i-2]!=null&&hist[i-1]!=null&&hist[i]!=null&&hist[i-1]>hist[i-2]&&hist[i]<hist[i-1]&&hist[i-1]>0)add("MACD_HIST_TURN_ONLY",dir,i);if(dir==="LONG"&&hist[i-2]!=null&&hist[i-1]!=null&&hist[i]!=null&&hist[i-1]<hist[i-2]&&hist[i]>hist[i-1]&&hist[i-1]<0)add("MACD_HIST_TURN_ONLY",dir,i);}
  // CHoCH + EMA cross in 0-3 bars, without MACD.
  for(const e of events){if(e.direction!==dir)continue;let ix=null;for(let j=e.index;j<=Math.min(n-2,e.index+3);j++)if(cross[dir][j]){ix=j;break;}if(ix!==null)add("CHOCH_EMA_NO_MACD_W3",dir,ix,{chochIndex:e.index,structureKey:e.structureKey,confirmLag:ix-e.index});}
  // CHoCH + MACD + volume, then EMA cross in 0-3 bars.
  for(const e of events){if(e.direction!==dir||!e.macdContraction||!volumeOK[e.index])continue;let ix=null;for(let j=e.index;j<=Math.min(n-2,e.index+3);j++)if(cross[dir][j]){ix=j;break;}if(ix!==null)add("CHOCH_MACD_VOLUME_EMA_W3",dir,ix,{chochIndex:e.index,structureKey:e.structureKey,confirmLag:ix-e.index});}
  // CHoCH + MACD + range expansion, then EMA cross in 0-3 bars.
  for(const e of events){if(e.direction!==dir||!e.macdContraction||!atrExpansion[e.index])continue;let ix=null;for(let j=e.index;j<=Math.min(n-2,e.index+3);j++)if(cross[dir][j]){ix=j;break;}if(ix!==null)add("CHOCH_MACD_RANGE_EMA_W3",dir,ix,{chochIndex:e.index,structureKey:e.structureKey,confirmLag:ix-e.index});}
 }
 for(const [k,a] of Object.entries(out)){const seen=new Set();out[k]=a.filter(x=>{const id=x.direction+":"+x.index;if(seen.has(id))return false;seen.add(id);return true;}).sort((a,b)=>a.index-b.index);}
 return out;
}
function replay(pair,bars,candidates,dir,exit,overlap=false){
 const trades=[],positions=[];let active=null;const signals=candidates.filter(x=>x.direction===dir);
 const byIndex=new Map();for(const s of signals){if(!byIndex.has(s.index))byIndex.set(s.index,[]);byIndex.get(s.index).push(s);}
 for(let i=40;i<bars.length-1;i++){
  const b=bars[i];
  for(let p=positions.length-1;p>=0;p--){const pos=positions[p];if(i<pos.entryIndex)continue;const sl=dir==="LONG"?b.low<=pos.stop:b.high>=pos.stop,tp=dir==="LONG"?b.high>=pos.target:b.low<=pos.target;let reason=null,px=null;if(sl||tp){reason=sl?"STOP":"TARGET";px=sl?pos.stop:pos.target;}else if(i-pos.entryIndex+1>=HOLD){reason="TIME";px=b.close;}if(reason){trades.push(closeTrade(pair,dir,pos,bars,px,reason,i));positions.splice(p,1);if(active===pos)active=null;}}
  const todays=byIndex.get(i)||[];if(!todays.length)continue;
  for(const sig of todays){if(!overlap&&active)continue;const a=atr(bars,i);if(!(a>0))continue;const entry=bars[i+1].open,risk=exit.stop*a;if(!(entry>0&&risk>0))continue;const pos={entryIndex:i+1,entry,risk,stop:dir==="LONG"?entry-risk:entry+risk,target:dir==="LONG"?entry+exit.target*a:entry-exit.target*a,signalTime:bars[i].timestamp+I4,chochIndex:sig.chochIndex??i,confirmLag:sig.confirmLag??0,structureKey:sig.structureKey??null};positions.push(pos);if(!overlap)active=pos;}
 }
 for(const pos of positions){const last=bars.at(-1);trades.push(closeTrade(pair,dir,pos,bars,last.close,"END",bars.length-1));}
 return trades;
}
function closeTrade(pair,dir,pos,bars,px,reason,i){return{pair,direction:dir,signalTime:pos.signalTime,entryTime:bars[pos.entryIndex].timestamp,exitTime:bars[i].timestamp,reason,grossR:(dir==="LONG"?px-pos.entry:pos.entry-px)/pos.risk,riskPct:pos.risk/pos.entry*100,holdBars:i-pos.entryIndex+1,confirmLag:pos.confirmLag,chochIndex:pos.chochIndex,structureKey:pos.structureKey};}
function stats(ts,cost){const closed=ts.filter(t=>t.reason!=="END").sort((a,b)=>a.entryTime-b.entryTime),rs=closed.map(t=>t.grossR-(cost/100)/t.riskPct),w=rs.filter(x=>x>0),l=rs.filter(x=>x<0),gw=w.reduce((a,b)=>a+b,0),gl=-l.reduce((a,b)=>a+b,0);return{trades:rs.length,wins:w.length,winRatePct:rs.length?+(w.length/rs.length*100).toFixed(1):null,expectancyR:rs.length?+mean(rs).toFixed(4):null,profitFactor:gl?+(gw/gl).toFixed(3):gw?"Infinity":null,netR:+rs.reduce((a,b)=>a+b,0).toFixed(2),avgHoldHours:closed.length?+mean(closed.map(t=>t.holdBars*4)).toFixed(1):null};}
function precision(cands,labels,bars,dir,periodEnd=null){const rows=cands.filter(x=>x.direction===dir),out={};for(const n of [6,12,18,42]){let hit=0,eligible=0;for(const s of rows){const end=s.index+n;if(end>=bars.length)continue;const horizonEnd=bars[Math.min(end,bars.length-1)].timestamp+I4;if(periodEnd!==null&&horizonEnd>periodEnd)continue;eligible++;const t=firstAfter(labels,s.signalTime);if(t!==null&&t<=horizonEnd)hit++;}out[n]={success:hit,eligible,precisionPct:eligible?+(100*hit/eligible).toFixed(1):null};}return out;}
function lead(cands,labels,dir,periodEnd=null){const rows=cands.filter(x=>x.direction===dir),lags=[];let never=0;for(const s of rows){const t=firstAfter(labels,s.signalTime);if(t===null||(periodEnd!==null&&t>periodEnd)){never++;continue;}lags.push((t-s.signalTime)/I4);}const sorted=[...lags].sort((a,b)=>a-b);return{n:lags.length,median4hCandles:median(lags),medianDays:median(lags.map(x=>x/6)),p25:sorted.length?sorted[Math.floor((sorted.length-1)*.25)]:null,p75:sorted.length?sorted[Math.floor((sorted.length-1)*.75)]:null,noFutureConfirmation:never,lags4h:lags};}
function period(t){return t.entryTime<TRAIN_END?"train2021_24":t.entryTime>=Q4?"q4_2026":"holdout2025_dec4";}
function summarize(trades,cost){const o={};for(const p of ["train2021_24","holdout2025_dec4","q4_2026"])o[p]=stats(trades.filter(t=>period(t)===p),cost);return o;}
async function main(){
 const allTrades=[],coverage=[],candidateReports=[],perPairTrades={};
 for(const symbol of SYMBOLS){const {bars,coverage:c}=await load(symbol);coverage.push(c);console.log("DATA",symbol,bars.length,c.from,c.to,c.sha256);const cand=makeCandidates(bars),labels=dailyLabels(bars);
  for(const [name,signals] of Object.entries(cand)){for(const dir of ["SHORT","LONG"]){const subset=signals.filter(x=>x.direction===dir);if(!subset.length)continue;const periodRows={train2021_24:subset.filter(x=>x.signalTime<TRAIN_END),holdout2025_dec4:subset.filter(x=>x.signalTime>=TRAIN_END&&x.signalTime<Q4),q4_2026:subset.filter(x=>x.signalTime>=Q4)};const periodEnds={train2021_24:TRAIN_END,holdout2025_dec4:Q4,q4_2026:bars.at(-1).timestamp+I4};const byPeriod=Object.fromEntries(Object.entries(periodRows).map(([p,rows])=>[p,{candidates:rows.length,precisionSwing:precision(rows,labels.swing[dir],bars,dir,periodEnds[p]),precisionDailyEmaCross:precision(rows,labels.cross[dir],bars,dir,periodEnds[p]),leadToDailyCross:lead(rows,labels.cross[dir],dir,periodEnds[p]),leadToSwingConfirmation:lead(rows,labels.swing[dir],dir,periodEnds[p])}]));candidateReports.push({pair:symbol,strategy:name,direction:dir,candidates:subset.length,byPeriod,emaConfirmationLag:subset.some(x=>x.confirmLag!=null)?{median:median(subset.map(x=>x.confirmLag??0)),counts:[0,1,2,3].map(k=>subset.filter(x=>(x.confirmLag??0)===k).length)}:null,precisionSwing:precision(subset,labels.swing[dir],bars,dir),precisionDailyEmaCross:precision(subset,labels.cross[dir],bars,dir),leadToDailyCross:lead(subset,labels.cross[dir],dir),leadToSwingConfirmation:lead(subset,labels.swing[dir],dir)});}
   for(const exit of EXIT_MODES)for(const overlap of [false,true])for(const dir of ["SHORT","LONG"]){const trades=replay(symbol,bars,signals,dir,exit,overlap).map(t=>({...t,strategy:name,exitMode:exit.name,overlap}));allTrades.push(...trades);}}
 }
 const names=[...new Set(allTrades.map(t=>t.strategy))],results=[];
 for(const name of names)for(const dir of ["SHORT","LONG"])for(const exit of EXIT_MODES)for(const overlap of [false,true])for(const cost of COSTS){const ts=allTrades.filter(t=>t.strategy===name&&t.direction===dir&&t.exitMode===exit.name&&t.overlap===overlap),closed=ts.filter(t=>t.reason!=="END");const train=closed.filter(t=>t.entryTime<TRAIN_END),hold=closed.filter(t=>t.entryTime>=TRAIN_END),q4=closed.filter(t=>t.entryTime>=Q4);const pairNet=Object.fromEntries(SYMBOLS.map(p=>[p,stats(hold.filter(t=>t.pair===p),cost)]));const ranked=Object.entries(pairNet).filter(([,v])=>v.trades).sort((a,b)=>(b[1].netR??0)-(a[1].netR??0));const without=(exclude)=>stats(hold.filter(t=>!exclude.includes(t.pair)),cost);results.push({strategy:name,direction:dir,exitMode:exit.name,overlap,costBps:cost,train2021_24:stats(train,cost),holdout2025_dec4:stats(hold,cost),q4_2026:stats(q4,cost),holdoutWithoutTopPair:without(ranked.slice(0,1).map(x=>x[0])),holdoutWithoutTopTwoPairs:without(ranked.slice(0,2).map(x=>x[0])),topPairs:ranked.slice(0,3).map(([pair,v])=>({pair,...v})),perPair:pairNet});}
 const report={generatedAt:new Date().toISOString(),source:"Binance Vision public Spot 4H monthly/daily klines",coverage,methodology:{universe:SYMBOLS,training:"2021-01-01 to 2024-12-31 UTC",holdout:"2025-01-01 to 2026-12-04 UTC",q4:"2026-10-01 to 2026-12-04 (subset of holdout)",closedCandles:"4H bars only; signal at candle close; entry next 4H open",choch:"Strict 2-left/2-right confirmed swing CHoCH, zero ATR break buffer; event uses unique structureKey; pivots become known only after right-side confirmation",macd:"Existing MACD histogram contraction over the three closed candles before CHoCH; held fixed at CHoCH for delayed EMA tests",ema:"Fresh EMA5/13 cross; W0 same candle, W1-3 permit first cross from CHoCH candle through CHoCH+N candles; entry next open after cross; one event one signal",exits:EXIT_MODES.map(x=>({name:x.name,stop:x.stop+" ATR",target:x.target+" ATR",maxHoldBars:HOLD})),overlap:"Primary non-overlap permits one open position per pair/strategy/direction; sensitivity also allows overlapping independent positions. Same-bar duplicate signals are deduplicated per direction/index.",costs:"20 and 40 bps round-trip, converted to R using initial risk percentage; stop-first if stop and target touched in same candle",precision:"Independent labels: daily 3-left/3-right pivot followed by close through prior 10-day opposite range; also daily EMA8/21 cross. Precision horizons 6/12/18/42 closed 4H candles. Lead times measured to next matching confirmation, reported in 4H candles and days.",limitations:"OHLC spot proxy; no order-book/slippage variability/funding; swing label is a rule-based confirmation, not a causal ground truth; HYPE has very short history; Q4 subset is not independent of holdout."},candidateReports,results,trades:allTrades};
 fs.mkdirSync("artifacts",{recursive:true});fs.writeFileSync("artifacts/delayed-choch-confirmation.json",JSON.stringify(report,null,2));
 const primary=results.filter(x=>x.exitMode==="1.5ATR_2.25ATR"&&!x.overlap&&x.costBps===40);
 console.log("PRIMARY_SUMMARY",JSON.stringify(primary.filter(x=>x.direction==="SHORT"),null,2));
 console.log("REPORT",JSON.stringify({results:results.length,candidateRows:candidateReports.length,trades:allTrades.length,coverage:coverage.map(x=>({symbol:x.symbol,bars:x.bars,from:x.from,to:x.to,sha256:x.sha256}))}));
}
main().catch(e=>{console.error(e);process.exitCode=1;});
