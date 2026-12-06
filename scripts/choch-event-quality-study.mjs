#!/usr/bin/env node
/**
 * Event-level CHoCH quality study. No entries, exits, position simulation or production imports.
 * Reuses the prior experiment's Binance Vision 4H data loader and exact 2/2 CHoCH definition.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import {execFileSync} from "node:child_process";
import {detectChochEvents} from "../lib/choch-reversal-research.mjs";

const SYMBOLS=["BTCUSDT","ETHUSDT","SOLUSDT","DOGEUSDT","LINKUSDT","ZECUSDT","NEARUSDT","SUIUSDT","VIRTUALUSDT","HYPEUSDT"];
const I4=14400000,DAY=86400000,HORIZONS=[6,12,18,42,84];
const EXPECTED={
BTCUSDT:"2f55750d0b326adf24c26e073607f6deaf14734c88721c2a0f6b47843e262cab",
ETHUSDT:"35bfc2f76feef735d5cbe8294ce7f74b1e31cc74e5d6a57f6b554d8284d346d4",
SOLUSDT:"cbbd923a6ca65c092e6ddb95676a03f9f165c5ea3f4fc3bc21976cf9a22d0f5c",
DOGEUSDT:"9fe1c83aefb38d30a10f31915f3b80a79c8efb30dd96d07272630a5584b334e7",
LINKUSDT:"8f2f2af70448b778b7c34d70562a810078b933f982fb18953fa0a8bf8df40468",
ZECUSDT:"944cde82645e985ca5935353632842d983dbdc66edf6b3b04e095b69c8126c8d",
NEARUSDT:"d25d875bc5d8b9a81f43d6a6e1620acb3b65c610823f95bf998bd2b7537c9d7c",
SUIUSDT:"e1d6e9eab142c8c81bfb620a4e1c3601c3ec6715c28a92f9ab746dc9211c2779",
VIRTUALUSDT:"49a44b275e1382d71bb1616e17b9082b5b5caf4c8ab7e3c8979c064a54911582",
HYPEUSDT:"437d19bbdf66efa5e59cc62413a929f4b3d9172689d653b32542698f304246ae"
};
const TRAIN_END=Date.parse("2025-01-01T00:00:00Z"),Y26=Date.parse("2026-01-01T00:00:00Z"),Q4=Date.parse("2026-10-01T00:00:00Z");
const mean=a=>a.length?a.reduce((x,y)=>x+y,0)/a.length:null;
const median=a=>{if(!a.length)return null;const x=[...a].sort((a,b)=>a-b);return x[Math.floor(x.length/2)];};
const quantile=(a,q)=>{if(!a.length)return null;const x=[...a].sort((a,b)=>a-b);return x[Math.min(x.length-1,Math.floor((x.length-1)*q))];};
const periods=[["train2021_24",0,TRAIN_END],["2025",TRAIN_END,Y26],["2026_jan_sep",Y26,Q4],["q4_2026",Q4,Date.parse("2026-12-05T00:00:00Z")]];
async function pool(xs,n,fn){let k=0;await Promise.all(Array.from({length:Math.min(n,xs.length)},async()=>{while(true){const i=k++;if(i>=xs.length)return;await fn(xs[i]);}}));}
const months=(a,b)=>{const out=[];let[y,m]=a.split("-").map(Number),[ey,em]=b.split("-").map(Number);while(y<ey||(y===ey&&m<=em)){out.push(y+"-"+String(m).padStart(2,"0"));if(++m===13){m=1;y++;}}return out;};
async function load(symbol){
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),"cx-choch-quality-")),rows=[],status=[];
 async function get(file,url){const res=await fetch(url,{signal:AbortSignal.timeout(45000)});if(res.status===404)return{missing:true};if(!res.ok)throw Error("HTTP "+res.status);const z=path.join(tmp,file);fs.writeFileSync(z,Buffer.from(await res.arrayBuffer()));const csv=execFileSync("unzip",["-p",z],{encoding:"utf8",maxBuffer:100*1024*1024});for(const line of csv.trim().split(/\r?\n/)){const v=line.split(",");if(v.length<6)continue;let t=+v[0];if(t>1e14)t/=1000;const b={timestamp:t,open:+v[1],high:+v[2],low:+v[3],close:+v[4],volume:+v[5]};if(Number.isFinite(t)&&[b.open,b.high,b.low,b.close,b.volume].every(Number.isFinite)&&b.close>0&&b.high>=b.low)rows.push(b);}fs.rmSync(z,{force:true});return{missing:false};}
 await pool(months("2021-01","2026-11"),4,async m=>{const f=symbol+"-4h-"+m+".zip";try{status.push({m,...await get(f,"https://data.binance.vision/data/spot/monthly/klines/"+symbol+"/4h/"+f)});}catch(e){status.push({m,error:String(e).slice(0,120)});}});
 await pool(["2026-12-01","2026-12-02","2026-12-03","2026-12-04"],2,async d=>{const f=symbol+"-4h-"+d+".zip";try{status.push({d,...await get(f,"https://data.binance.vision/data/spot/daily/klines/"+symbol+"/4h/"+f)});}catch(e){status.push({d,error:String(e).slice(0,120)});}});
 fs.rmSync(tmp,{recursive:true,force:true});rows.sort((a,b)=>a.timestamp-b.timestamp);const bars=[];for(const b of rows)if(!bars.length||bars.at(-1).timestamp!==b.timestamp)bars.push(b);
 const closed=bars.filter(b=>b.timestamp+I4<=Date.now());const hash=crypto.createHash("sha256").update(closed.map(b=>[b.timestamp,b.open,b.high,b.low,b.close,b.volume].join(",")).join("\n")).digest("hex");
 if(hash!==EXPECTED[symbol])throw Error("DATA HASH MISMATCH "+symbol+" expected "+EXPECTED[symbol]+" got "+hash);
 return{bars:closed,coverage:{symbol,bars:closed.length,from:new Date(closed[0].timestamp).toISOString(),to:new Date(closed.at(-1).timestamp).toISOString(),sha256:hash}};
}
function ema(values,p){const out=Array(values.length).fill(null);if(values.length<p)return out;let v=values.slice(0,p).reduce((a,b)=>a+b,0)/p;out[p-1]=v;const k=2/(p+1);for(let i=p;i<values.length;i++){v=values[i]*k+v*(1-k);out[i]=v;}return out;}
function dailyRegime(bars){const map=new Map();for(const b of bars){const t=Math.floor(b.timestamp/DAY)*DAY;let d=map.get(t);if(!d)map.set(t,d={timestamp:t,close:b.close});else d.close=b.close;}const ds=[...map.values()].sort((a,b)=>a.timestamp-b.timestamp),c=ds.map(x=>x.close),e8=ema(c,8),e21=ema(c,21);return{ds,e8,e21,at(time){let lo=0,hi=ds.length;while(lo<hi){const m=(lo+hi)>>1;if(ds[m].timestamp+DAY<=time)lo=m+1;else hi=m;}const i=lo-1;if(i<0||e8[i]==null||e21[i]==null)return"neutral";return e8[i]>e21[i]?"bullish":e8[i]<e21[i]?"bearish":"neutral";}};}
function tr(b,i){const p=b[i-1];return Math.max(b[i].high-b[i].low,Math.abs(b[i].high-p.close),Math.abs(b[i].low-p.close));}
function med(a){return median(a);}
function pivot(b,i,left,right,kind){if(i-left<0||i+right>=b.length)return false;const v=kind==="high"?b[i].high:b[i].low;for(let j=i-left;j<=i+right;j++){if(j===i)continue;if(kind==="high"?b[j].high>=v:b[j].low<=v)return false;}return true;}
function grade(b,event){
 const parts=event.structureKey.split(":").slice(1).map(Number),idx=parts;
 const isGrade=n=>idx.length===4&&idx.every((p,k)=>pivot(b,p,n,n,k%2===0?(event.direction==="SHORT"?"low":"high"):(event.direction==="SHORT"?"high":"low")));
 if(isGrade(5))return"major_5x5";
 if(isGrade(3))return"major_3x3";
 return"minor_2x2";
}
function periodOf(t){for(const [n,a,z] of periods)if(t>=a&&t<z)return n;return"outside";}
function bucketVolume(x){return x<1?"low_<1x":x<1.5?"mid_1_1.5x":"high_>=1.5x";}
function bucketRange(x){return x<1?"low_<1x":x<1.5?"mid_1_1.5x":"high_>=1.5x";}
function bucketGap(x){return x===null?"first":x<42?"under_7d":x<180?"7_30d":"over_30d";}
function summarizeEvents(rows){
 const out={events:rows.length,byDirection:{},reclaim:{},medianBarsToReclaim:null,medianExcursionATR:null};
 for(const d of ["SHORT","LONG"]){const r=rows.filter(x=>x.direction===d);out.byDirection[d]=r.length;}
 for(const h of [6,12,18]){const eligible=rows.filter(x=>x.reclaimEligible[h]);const hits=eligible.filter(x=>x.reclaimBars!==null&&x.reclaimBars<=h);out.reclaim[h]={reclaimed:hits.length,eligible:eligible.length,precisionPct:eligible.length?+(100*hits.length/eligible.length).toFixed(1):null};}
 const rt=rows.filter(x=>x.reclaimBars!==null).map(x=>x.reclaimBars),ex=rows.filter(x=>x.excursionBeforeReclaimATR!==null).map(x=>x.excursionBeforeReclaimATR);
 out.medianBarsToReclaim=median(rt);out.medianExcursionATR=median(ex);return out;
}
function forward(rows,bars,dirField="direction"){
 const out={};for(const h of HORIZONS){const a=rows.filter(e=>e.index+h<bars.length);const r=a.map(e=>{const future=bars[e.index+h].close;return(e.direction==="SHORT"?e.close-future:future-e.close)/e.atr;});out[h]={n:r.length,meanR:mean(r),medianR:median(r),positivePct:r.length?100*r.filter(x=>x>0).length/r.length:null};}return out;
}
function seeded(seed){let x=seed>>>0;return()=>{x=(1664525*x+1013904223)>>>0;return x/4294967296;};}
function mainSummary(rows){const out={};for(const [p] of periods){const r=rows.filter(x=>x.period===p);out[p]={...summarizeEvents(r),forward:forward(rByIndex(r),r[0]?.barsRef??[])};}return out;}
function rByIndex(r){return r;}
function aggregateBuckets(events,keys){
 const out=[];for(const key of keys){const vals=[...new Set(events.map(e=>e[key]))].sort();for(const val of vals){const rows=events.filter(e=>e[key]===val);const eligible=rows.filter(e=>e.reclaimEligible[12]),hit=eligible.filter(e=>e.reclaimBars!==null&&e.reclaimBars<=12);out.push({feature:key,bucket:val,events:rows.length,reclaim12:hit.length,eligible12:eligible.length,reclaim12Pct:eligible.length?+(100*hit.length/eligible.length).toFixed(1):null,medianReclaimBars:median(rows.filter(e=>e.reclaimBars!==null).map(e=>e.reclaimBars)),medianExcursionATR:median(rows.filter(e=>e.excursionBeforeReclaimATR!==null).map(e=>e.excursionBeforeReclaimATR))});}}return out;
}
function featureStats(rows){const by={};for(const [p] of periods){const r=rows.filter(x=>x.period===p);by[p]={events:r.length,reclaim6:summarizeEvents(r).reclaim[6],reclaim12:summarizeEvents(r).reclaim[12],reclaim18:summarizeEvents(r).reclaim[18],medianTimeToReclaimBars:median(r.filter(x=>x.reclaimBars!==null).map(x=>x.reclaimBars)),medianExcursionATR:median(r.filter(x=>x.excursionBeforeReclaimATR!==null).map(x=>x.excursionBeforeReclaimATR))};}return by;}
function buildEventFeatures(bars,events,regime){
 const out=[],prior=[];for(const e of events){const i=e.index,closeTime=bars[i].timestamp+I4,a=e.atr,prevVol=med(bars.slice(Math.max(0,i-20),i).map(x=>x.volume)),prevAtr=med(bars.slice(Math.max(1,i-20),i).map((_,k)=>tr(bars,Math.max(1,i-20)+k)));const relVol=prevVol>0?bars[i].volume/prevVol:null,rangeRatio=prevAtr>0?(bars[i].high-bars[i].low)/prevAtr:null;const dr=regime.at(closeTime),aligned=dr==="neutral"?"neutral":((e.direction==="LONG"&&dr==="bullish")||(e.direction==="SHORT"&&dr==="bearish"))?"with_daily_ema":"against_daily_ema";const gap=prior.length?i-prior.at(-1).index:null;
  let reclaimBars=null,maxBeyond=0,excursion=null;const maxH=Math.min(84,bars.length-1-i);let maxClose=0;
  for(let k=0;k<=maxH;k++){const b=bars[i+k];const beyond=e.direction==="SHORT"?e.brokenLevel-b.low:b.high-e.brokenLevel;maxBeyond=Math.max(maxBeyond,beyond,0);const reclaimed=e.direction==="SHORT"?b.close>e.brokenLevel:b.close<e.brokenLevel;if(k>0&&reclaimed){reclaimBars=k;excursion=maxBeyond/a;break;}}
  if(reclaimBars===null&&maxH>0)excursion=maxBeyond/a;
  const reclaimEligible={};const pEnd=periods.find(x=>x[0]===periodOf(closeTime))?.[2]??bars.at(-1).timestamp+I4;for(const h of [6,12,18])reclaimEligible[h]=i+h<bars.length&&closeTime+h*I4<=pEnd;
  const obj={pair:e.pair,direction:e.direction,index:i,signalTime:closeTime,period:periodOf(closeTime),year:new Date(closeTime).getUTCFullYear(),close:e.close,brokenLevel:e.brokenLevel,atr:a,structureKey:e.structureKey,macdContraction:e.macdContraction,rsiDivergence:e.rsiDivergence,dailyRegime:dr,alignment:aligned,pivotGrade:grade(bars,e),relativeVolume:relVol,volumeBucket:relVol===null?"unknown":bucketVolume(relVol),rangeExpansion:rangeRatio,rangeBucket:rangeRatio===null?"unknown":bucketRange(rangeRatio),barsSincePriorChoch:gap,timeSincePriorBucket:bucketGap(gap),reclaimBars,excursionBeforeReclaimATR:excursion,maxBeyondATR:maxBeyond/a,reclaimEligible};
  for(const h of HORIZONS){obj["fwd"+h+"R"]=i+h<bars.length?(e.direction==="SHORT"?e.close-bars[i+h].close:bars[i+h].close-e.close)/a:null;const td=dr==="bullish"?"LONG":dr==="bearish"?"SHORT":null;obj["trendFwd"+h+"R"]=td&&i+h<bars.length?(td==="SHORT"?e.close-bars[i+h].close:bars[i+h].close-e.close)/a:null;}
  out.push(obj);prior.push({index:i});}
 return out;
}
function matchedControls(events,bars,regime,seed){
 const rand=seeded(seed),occupied=new Set(),pools=new Map();
 for(const e of events)for(let i=Math.max(40,e.index-84);i<=Math.min(bars.length-85,e.index+84);i++)occupied.add(i);
 for(let i=40;i<bars.length-84;i++){if(occupied.has(i))continue;const t=bars[i].timestamp+I4,key=new Date(t).getUTCFullYear()+"|"+regime.at(t);if(!pools.has(key))pools.set(key,[]);pools.get(key).push(i);}
 for(const arr of pools.values()){for(let i=arr.length-1;i>0;i--){const j=Math.floor(rand()*(i+1));[arr[i],arr[j]]=[arr[j],arr[i]];}}
 const cursors=new Map(),out=[];for(const e of events){const key=e.year+"|"+e.dailyRegime,candidates=pools.get(key)||[],cursor=cursors.get(key)||0;if(cursor>=candidates.length)continue;const ix=candidates[cursor];cursors.set(key,cursor+1);const a=med(bars.slice(Math.max(1,ix-14),ix).map((_,k)=>tr(bars,Math.max(1,ix-14)+k)));if(!(a>0))continue;const row={pair:e.pair,sourceEventIndex:e.index,direction:e.direction,year:e.year,period:e.period,dailyRegime:e.dailyRegime,alignment:e.alignment,atr:a,index:ix,close:bars[ix].close};for(const h of HORIZONS){row["fwd"+h+"R"]=e.direction==="SHORT"?(bars[ix].close-bars[ix+h].close)/a:(bars[ix+h].close-bars[ix].close)/a;const td=e.dailyRegime==="bullish"?"LONG":e.dailyRegime==="bearish"?"SHORT":null;row["trendFwd"+h+"R"]=td?(td==="SHORT"?(bars[ix].close-bars[ix+h].close)/a:(bars[ix+h].close-bars[ix].close)/a):null;}out.push(row);}return out;
}
function forwardCompare(candidates,randoms){const out={},controlByEvent=new Map(randoms.map(x=>[x.pair+"|"+x.sourceEventIndex,x]));for(const h of HORIZONS){const k="fwd"+h+"R",all=candidates.filter(x=>x[k]!==null).map(x=>x[k]),pairs=candidates.filter(x=>x[k]!==null&&controlByEvent.has(x.pair+"|"+x.index)).map(x=>({candidate:x[k],random:controlByEvent.get(x.pair+"|"+x.index)[k]})).filter(x=>x.random!==null),a=pairs.map(x=>x.candidate),b=pairs.map(x=>x.random);out[h]={candidateAllN:all.length,candidateAllMeanR:mean(all),pairedN:pairs.length,pairedCandidateMeanR:mean(a),pairedCandidateMedianR:median(a),pairedCandidatePositivePct:a.length?100*a.filter(x=>x>0).length/a.length:null,matchedRandomMeanR:mean(b),matchedRandomMedianR:median(b),matchedRandomPositivePct:b.length?100*b.filter(x=>x>0).length/b.length:null,pairedMeanDifferenceR:mean(a)!==null&&mean(b)!==null?mean(a)-mean(b):null};}return out;}
function trendForwardCompare(candidates){const out={};for(const h of HORIZONS){const k="trendFwd"+h+"R",a=candidates.filter(x=>x[k]!==null).map(x=>x[k]);out[h]={n:a.length,meanR:mean(a),medianR:median(a),positivePct:a.length?100*a.filter(x=>x>0).length/a.length:null};}return out;}
function w3CandidateSignals(bars,events){
 const closes=bars.map(x=>x.close),e5=ema(closes,5),e13=ema(closes,13),out=[];
 for(const e of events){if(!e.macdContraction)continue;for(let j=e.index;j<=Math.min(bars.length-2,e.index+3);j++){if(j>0&&e5[j-1]!=null&&e13[j-1]!=null&&e5[j]!=null&&e13[j]!=null&&e5[j-1]>=e13[j-1]&&e5[j]<e13[j]){out.push({event:e,confirmIndex:j,confirmTime:bars[j].timestamp+I4});break;}}}
 return out;
}
async function main(){
 const coverage=[],all=[],controlAll=[],pairDetails=[],w3Decomp=[];
 for(const symbol of SYMBOLS){const {bars,coverage:c}=await load(symbol);coverage.push(c);const regime=dailyRegime(bars),events=detectChochEvents(bars,{left:2,right:2,breakBufferAtr:0}).map(e=>({...e,pair:symbol}));const feats=buildEventFeatures(bars,events,regime);for(const e of feats)e.barsRef=undefined;
  const controls=matchedControls(feats,bars,regime,0xC0FFEE+SYMBOLS.indexOf(symbol));all.push(...feats);controlAll.push(...controls);
  const w3=w3CandidateSignals(bars,events);for(const s of w3){const dr=regime.at(s.event.timestamp+I4);w3Decomp.push({pair:symbol,direction:s.event.direction,signalTime:s.confirmTime,year:new Date(s.confirmTime).getUTCFullYear(),period:periodOf(s.confirmTime),dailyRegime:dr,alignment:dr==="neutral"?"neutral":((s.event.direction==="LONG"&&dr==="bullish")||(s.event.direction==="SHORT"&&dr==="bearish"))?"with_daily_ema":"against_daily_ema",eventIndex:s.event.index,confirmIndex:s.confirmIndex,confirmLag:s.confirmIndex-s.event.index});}
  pairDetails.push({pair:symbol,events:events.length,short:events.filter(e=>e.direction==="SHORT").length,long:events.filter(e=>e.direction==="LONG").length,w3Signals:w3.length});
  console.log("DATA_OK",symbol,bars.length,c.sha256,"events",events.length,"w3",w3.length);
 }
 // Remove internal-only fields before serialization.
 const events=all.map(({barsRef,...x})=>x);
 const baseByPeriod={};for(const [p] of periods){const r=events.filter(x=>x.period===p);baseByPeriod[p]={events:r.length,short:r.filter(x=>x.direction==="SHORT").length,long:r.filter(x=>x.direction==="LONG").length,reclaim:{}};for(const h of [6,12,18]){const eligible=r.filter(x=>x.reclaimEligible[h]),hits=eligible.filter(x=>x.reclaimBars!==null&&x.reclaimBars<=h);baseByPeriod[p].reclaim[h]={reclaimed:hits.length,eligible:eligible.length,ratePct:eligible.length?+(100*hits.length/eligible.length).toFixed(2):null};}}
 const buckets={all:aggregateBuckets(events,["alignment","pivotGrade","volumeBucket","rangeBucket","timeSincePriorBucket"]),byPeriod:Object.fromEntries(periods.map(([p])=>[p,aggregateBuckets(events.filter(x=>x.period===p),["alignment","pivotGrade","volumeBucket","rangeBucket","timeSincePriorBucket"])]))};
 const forwardByPeriod={};for(const [p] of periods){const c=events.filter(x=>x.period===p),r=controlAll.filter(x=>x.period===p);forwardByPeriod[p]={chochDirection:forwardCompare(c,r),dailyTrendDirection:trendForwardCompare(c)};}
 const forwardByAlignment={};for(const a of ["with_daily_ema","against_daily_ema","neutral"]){const c=events.filter(x=>x.alignment===a),r=controlAll.filter(x=>x.alignment===a);forwardByAlignment[a]={chochDirection:forwardCompare(c,r),dailyTrendDirection:trendForwardCompare(c)};}
 const w3YearRegime={};for(const key of ["period","year","alignment","pair"]){const vals=[...new Set(w3Decomp.map(x=>String(x[key])))].sort();w3YearRegime[key]=vals.map(v=>{const r=w3Decomp.filter(x=>String(x[key])===v);return{bucket:v,signals:r.length,short:r.filter(x=>x.direction==="SHORT").length,long:r.filter(x=>x.direction==="LONG").length,medianConfirmLag:median(r.map(x=>x.confirmLag))};});}
 const report={generatedAt:new Date().toISOString(),workflow:"research only; event classification and forward-return diagnostics; no trade simulation",source:"Binance Vision public Spot 4H monthly/daily klines",datasetManifestSha256:"83768a8ca0ea9af97d26291a8facc2351b16d4b10306c1638d80f0bd376f5aa5",coverage,pairDetails,methodology:{choch:"Exact prior study detectChochEvents left=2,right=2,breakBufferAtr=0; event timestamp is close of confirmed 4H break candle; pivots only known after right-hand confirmation",reclaim:"SHORT reclaim = a later 4H close above broken swing low; LONG reclaim = later close below broken swing high; wick-only reclaim does not count. Reclaim horizon 6/12/18 closed candles. Max excursion beyond level before reclaim in event ATR; if no reclaim, excursion measured through 84 bars or available data.",majorPivot:"All four structural pivots tested at same indices for 3/3 then 5/5 confirmation; grade 5x5, 3x3, otherwise 2x2/minor.",dailyRegime:"Daily EMA8/21 using only fully completed daily bars available at event close. Neutral if insufficient/flat.",volume:"Break-candle volume divided by median volume of preceding 20 closed 4H bars.",range:"Break-candle high-low divided by median true range of preceding 20 closed 4H bars.",timeSincePrior:"Bars since previous CHoCH event on same pair; first event separately.",forwardReturn:"Direction-adjusted close-to-close return divided by ATR at event, no exits/position simulation. Horizons 6/12/18/42/84 closed 4H candles.",matchedBaseline:"One deterministic random control per event without replacement within each pair, calendar year and daily EMA regime; same directional orientation; controls exclude +/-84 bars around any CHoCH event; seed fixed 0xC0FFEE+pair index. Events without an available unique control are omitted from paired comparisons. This is a matched random-time baseline, not an optimised strategy.",periods:Object.fromEntries(periods.map(([p,a,z])=>[p,{start:new Date(a).toISOString(),end:new Date(z).toISOString()}])),w3Decomposition:"W3 signal census only: CHoCH+MACD contraction followed by EMA5/13 bearish/bullish cross within 0-3 candles. No PnL recalculation or trade simulation; reports signal counts by year/regime/pair."},baseRateByPeriod:baseByPeriod,featureBuckets:buckets,featureBucketByPeriod:Object.fromEntries(periods.map(([p])=>[p,{...featureStats(events.filter(x=>x.period===p))}])),forwardByPeriod,forwardByDailyRegime:forwardByAlignment,w3SignalDecomposition:w3YearRegime,events,matchedRandomControls:controlAll};
 fs.mkdirSync("artifacts",{recursive:true});fs.writeFileSync("artifacts/choch-event-quality.json",JSON.stringify(report));
 const compact={baseRateByPeriod:baseByPeriod,featureBuckets:buckets,forwardByPeriod,w3SignalDecomposition:w3YearRegime,pairDetails,coverage};console.log("SUMMARY",JSON.stringify(compact,null,2));
}
main().catch(e=>{console.error(e);process.exitCode=1;});
