#!/usr/bin/env node
/**
 * Research-only V28 reversal timing replay.
 * 4H V28 reversal setup; 15m entry timing; 15m ATR risk; short holding windows.
 * Binance public spot 15m candles, identical Aug-Nov 2026 sample, no production imports.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

const SYMBOLS=["BTCUSDT","ETHUSDT","SOLUSDT","HYPEUSDT","DOGEUSDT","LINKUSDT","ZECUSDT","VIRTUALUSDT","NEARUSDT","SUIUSDT"];
const MONTHS=["2026-08","2026-09","2026-10","2026-11"];
const I15=900000,I4=14400000,OOS=Date.parse("2026-11-01T00:00:00Z");
const mean=a=>a.length?a.reduce((x,y)=>x+y,0)/a.length:0;
const ema=(a,p)=>{if(!a.length)return[];const k=2/(p+1),o=[a[0]];for(let i=1;i<a.length;i++)o.push(a[i]*k+o[i-1]*(1-k));return o;};
function rsi(a,p=14){if(a.length<=p)return[];let g=0,l=0;for(let i=1;i<=p;i++){const d=a[i]-a[i-1];if(d>0)g+=d;else l-=d;}let ag=g/p,al=l/p,o=[al===0?100:100-100/(1+ag/al)];for(let i=p+1;i<a.length;i++){const d=a[i]-a[i-1];ag=(ag*(p-1)+Math.max(d,0))/p;al=(al*(p-1)+Math.max(-d,0))/p;o.push(al===0?100:100-100/(1+ag/al));}return o;}
function stoch(a){const rv=rsi(a),raw=[];for(let i=13;i<rv.length;i++){const w=rv.slice(i-13,i+1),lo=Math.min(...w),hi=Math.max(...w);raw.push(hi===lo?50:(rv[i]-lo)/(hi-lo)*100);}const k=[];for(let i=2;i<raw.length;i++)k.push(mean(raw.slice(i-2,i+1)));return{k:k.at(-1)??50,prevK:k.at(-2)??50,d:mean(k.slice(-3)),prevD:mean(k.slice(-4,-1))};}
function atr(a,p=14){const tr=[];for(let i=Math.max(1,a.length-p);i<a.length;i++){const x=a[i],q=a[i-1];tr.push(Math.max(x.high-x.low,Math.abs(x.high-q.close),Math.abs(x.low-q.close)));}return mean(tr);}
function daily(a){const m=new Map();for(const x of a){const k=new Date(x.timestamp).toISOString().slice(0,10);if(!m.has(k))m.set(k,[]);m.get(k).push(x);}return[...m.values()].filter(x=>x.length===6).map(x=>({timestamp:x[0].timestamp,open:x[0].open,high:Math.max(...x.map(y=>y.high)),low:Math.min(...x.map(y=>y.low)),close:x.at(-1).close}));}
function macro(a){const d=daily(a);if(d.length<25)return null;const c=d.map(x=>x.close),x=ema(c,8).at(-1),y=ema(c,21).at(-1);return x>y?"LONG":x<y?"SHORT":null;}
function reversalSetup(a){
 const dir=macro(a);if(!dir||a.length<80)return null;
 const last=a.at(-1),c=a.map(x=>x.close),s=stoch(c);
 const high=dir==="LONG",p=[];
 for(let i=2;i<a.length-2;i++){const v=high?a[i].high:a[i].low;let ok=true;for(let j=1;j<=2;j++)if(high?(v<=a[i-j].high||v<=a[i+j].high):(v>=a[i-j].low||v>=a[i+j].low))ok=false;if(ok)p.push({i,price:v});}
 const ps=p.slice(-5);if(ps.length<2)return null;
 const n=ps.length,sx=ps.reduce((q,x)=>q+x.i,0),sy=ps.reduce((q,x)=>q+x.price,0),sxy=ps.reduce((q,x)=>q+x.i*x.price,0),sx2=ps.reduce((q,x)=>q+x.i*x.i,0),den=n*sx2-sx*sx;if(!den)return null;
 const slope=(n*sxy-sx*sy)/den,intercept=(sy-slope*sx)/n;
 if(high?slope>=0:slope<=0)return null;
 const line=slope*(a.length-1)+intercept;
 if(Math.abs(last.close-line)/last.close>0.012)return null;
 const extreme=high?(s.k>80&&s.k<s.d):(s.k<20&&s.k>s.d);
 const rv=rsi(c).at(-1)??50,e21=ema(c,21).at(-1)??last.close;
 const reversal=high?"SHORT":"LONG";
 const exhausted=reversal==="LONG"?(s.k>=95||rv>=78||last.close>e21*1.03):(s.k<=5||rv<=22||last.close<e21*.97);
 return extreme&&!exhausted?reversal:null;
}
function trigger(mode,bars,i,dir){
 if(mode==="IMMEDIATE")return true;
 const c=bars.slice(0,i+1),cl=c.map(x=>x.close),s=stoch(cl);
 if(mode==="STOCH_15M")return dir==="LONG"?(s.prevK<=s.prevD&&s.k>s.d&&s.k<40):(s.prevK>=s.prevD&&s.k<s.d&&s.k>60);
 if(mode==="EMA_CROSS_15M"){const f=ema(cl,8),sl=ema(cl,21),n=f.length-1;return dir==="LONG"?(f[n]>sl[n]&&f[n-1]<=sl[n-1]):(f[n]<sl[n]&&f[n-1]>=sl[n-1]);}
 if(mode==="BREAK_PREV_15M")return dir==="LONG"?bars[i].close>bars[i-1].high:bars[i].close<bars[i-1].low;
 return false;
}
function pct(dir,e,x){return(dir==="LONG"?x-e:e-x)/e*100;}
function run(pair,bars,mode,targetATR,holdBars,costBps){
 const trades=[];let active=null,armed=null,lastSetup=-1;
 const c4=[];for(let i=0;i<bars.length;i+=16){const b=bars.slice(i,i+16);if(b.length===16)c4.push({timestamp:b[0].timestamp,open:b[0].open,high:Math.max(...b.map(x=>x.high)),low:Math.min(...b.map(x=>x.low)),close:b.at(-1).close});}
 let c4idx=0;
 for(let i=100;i<bars.length-1;i++){
   const bar=bars[i];
   while(c4idx<c4.length&&c4[c4idx].timestamp+I4<=bar.timestamp){c4idx++;}
   // Resolve active position on each closed 15m candle.
   if(active){
     const stop=active.dir==="LONG"?bar.low<=active.stop:bar.high>=active.stop;
     const target=active.dir==="LONG"?bar.high>=active.target:bar.low<=active.target;
     let reason=null,exit=null;
     if(stop||target){reason=stop?"STOP":"TARGET";exit=stop?active.stop:active.target;}
     else if(i-active.entryIndex+1>=holdBars){reason="TIME";exit=bar.close;}
     if(reason){const raw=pct(active.dir,active.entry,exit);trades.push({...active,exitTime:bar.timestamp+I15,exit,reason,grossPct:raw,netPct:raw-costBps/100,holdMinutes:(bar.timestamp+I15-active.entryTime)/60000,maePct:active.maePct,mfePct:active.mfePct});active=null;}
   }
   if(active) {
     const fav=active.dir==="LONG"?(bar.high-active.entry)/active.entry*100:(active.entry-bar.low)/active.entry*100;
     const adv=active.dir==="LONG"?(active.entry-bar.low)/active.entry*100:(bar.high-active.entry)/active.entry*100;
     active.mfePct=Math.max(active.mfePct,fav);active.maePct=Math.max(active.maePct,adv);
     continue;
   }
   // Arm only when a fully closed 4H candle confirms the exact historical setup.
   const closed4h=c4.filter(x=>x.timestamp+I4<=bar.timestamp);
   if(closed4h.length>=80){const id=closed4h.length-1;if(id!==lastSetup){const dir=reversalSetup(closed4h);if(dir){armed={dir,setupTime:closed4h[id].timestamp+I4,expires:closed4h[id].timestamp+I4+I4};lastSetup=id;}else lastSetup=id;}}
   if(!armed)continue;
   if(bar.timestamp>=armed.expires){armed=null;continue;}
   if(bar.timestamp<armed.setupTime)continue;
   if(i<30||!trigger(mode,bars,i,armed.dir))continue;
   const vol=atr(bars.slice(0,i+1));if(!(vol>0)){armed=null;continue;}
   const entry=bars[i+1].open,stopDist=1.5*vol,targetDist=targetATR*vol;
   const stop=armed.dir==="LONG"?entry-stopDist:entry+stopDist,target=armed.dir==="LONG"?entry+targetDist:entry-targetDist;
   active={pair,mode,targetATR,holdBars,costBps,dir:armed.dir,setupTime:armed.setupTime,entryTime:bars[i+1].timestamp,entryIndex:i+1,entry,stop,target,entryDelayMinutes:(bars[i+1].timestamp-armed.setupTime)/60000,maePct:0,mfePct:0};
   armed=null;
 }
 if(active){const b=bars.at(-1),raw=pct(active.dir,active.entry,b.close);trades.push({...active,exitTime:b.timestamp+I15,exit:b.close,reason:"END",grossPct:raw,netPct:raw-costBps/100,holdMinutes:(b.timestamp+I15-active.entryTime)/60000});}
 return trades;
}
function metrics(t){const r=t.map(x=>x.netPct),w=r.filter(x=>x>0),l=r.filter(x=>x<0),gw=w.reduce((a,b)=>a+b,0),gl=-l.reduce((a,b)=>a+b,0);return{trades:r.length,wins:w.length,losses:l.length,winRatePct:r.length?+(w.length/r.length*100).toFixed(2):null,expectancyPct:r.length?+mean(r).toFixed(4):null,profitFactor:gl?+(gw/gl).toFixed(3):gw?"Infinity":null,netSumPct:+r.reduce((a,b)=>a+b,0).toFixed(2),avgEntryDelayMin:+mean(t.map(x=>x.entryDelayMinutes)).toFixed(1),avgHoldMin:+mean(t.map(x=>x.holdMinutes)).toFixed(1),avgMFE:+mean(t.map(x=>x.mfePct??0)).toFixed(3),avgMAE:+mean(t.map(x=>x.maePct??0)).toFixed(3),targets:t.filter(x=>x.reason==="TARGET").length,stops:t.filter(x=>x.reason==="STOP").length,timeExits:t.filter(x=>x.reason==="TIME").length};}
async function appendArchive(url,file,tmp,rows){
 const zip=path.join(tmp,file),res=await fetch(url,{signal:AbortSignal.timeout(30000)});
 if(!res.ok)throw new Error("HTTP "+res.status);
 fs.writeFileSync(zip,Buffer.from(await res.arrayBuffer()));
 const csv=execFileSync("unzip",["-p",zip],{encoding:"utf8",maxBuffer:100*1024*1024});
 for(const line of csv.trim().split(/\r?\n/)){const v=line.split(",");if(v.length<6)continue;const t=Number(v[0]);if(Number.isFinite(t))rows.push({timestamp:t,open:+v[1],high:+v[2],low:+v[3],close:+v[4],volume:+v[5]});}
}
async function load(symbol){
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),"cx15-")),rows=[];
 for(const month of MONTHS){
  const file=symbol+"-15m-"+month+".zip",url="https://data.binance.vision/data/spot/monthly/klines/"+symbol+"/15m/"+file;
  try{await appendArchive(url,file,tmp,rows);}
  catch(e){
   console.log("MONTHLY_MISSING "+symbol+" "+month+" "+e.message);
   if(month==="2026-11"){
    for(let startDay=1;startDay<=30;startDay+=5){
     const days=Array.from({length:Math.min(5,31-startDay)},(_,j)=>startDay+j);
     await Promise.all(days.map(async day=>{
      const date="2026-11-"+String(day).padStart(2,"0"),dailyFile=symbol+"-15m-"+date+".zip";
      const dailyUrl="https://data.binance.vision/data/spot/daily/klines/"+symbol+"/15m/"+dailyFile;
      try{await appendArchive(dailyUrl,dailyFile,tmp,rows);}catch(err){console.log("DAILY_MISSING "+symbol+" "+date+" "+err.message);}
     }));
    }
   }
  }
 }
 fs.rmSync(tmp,{recursive:true,force:true});
 rows.sort((a,b)=>a.timestamp-b.timestamp);
 const dedup=rows.filter((x,i)=>i===0||x.timestamp!==rows[i-1].timestamp);
 const cutoff=Date.now()-2*I15,filtered=dedup.filter(x=>x.timestamp+I15<=cutoff);
 console.log("DATA "+symbol+" raw="+rows.length+" dedup="+dedup.length+" usable="+filtered.length+" first="+(dedup[0]?.timestamp??"—")+" last="+(dedup.at(-1)?.timestamp??"—")+" now="+Date.now());
 return filtered;
}
async function main(){
 const configs=[];for(const mode of ["IMMEDIATE","STOCH_15M","EMA_CROSS_15M","BREAK_PREV_15M"])for(const targetATR of [1.5,2.25])for(const holdBars of [4,8,16])for(const costBps of [20,40])configs.push({mode,targetATR,holdBars,costBps});
 const all=[],coverage=[];
 for(const s of SYMBOLS){const bars=await load(s);if(bars.length<3000){console.log("SKIP "+s+" bars="+bars.length);continue;}coverage.push({pair:s,bars:bars.length,from:new Date(bars[0].timestamp).toISOString(),to:new Date(bars.at(-1).timestamp).toISOString()});for(const q of configs){const t=run(s,bars,q.mode,q.targetATR,q.holdBars,q.costBps);all.push(...t.map(x=>({...x,oos:x.entryTime>=OOS})));}}
 if(coverage.length<8)throw Error("Insufficient coverage: "+coverage.length+" pairs");
 const summary=configs.map(q=>{const t=all.filter(x=>x.mode===q.mode&&x.targetATR===q.targetATR&&x.holdBars===q.holdBars&&x.costBps===q.costBps&&x.oos);return{...q,holdHours:q.holdBars*.25,...metrics(t),byDirection:{LONG:metrics(t.filter(x=>x.dir==="LONG")),SHORT:metrics(t.filter(x=>x.dir==="SHORT"))},byPair:coverage.map(p=>({pair:p.pair,...metrics(t.filter(x=>x.pair===p.pair))}))};});
 const report={generatedAt:new Date().toISOString(),dataSource:"Binance public spot 15m klines, Aug-Nov 2026; 4H candles aggregated from same 15m series",universe:coverage,methodology:{setup:"Historical V28 reversal setup evaluated only on completed 4H candles: opposing 2-bar confirmed pivot trendline, last five pivots, 1.2% proximity, 4H StochRSI turn, exhaustion veto.",entry:"After setup closes, wait up to one 4H window for 15m execution trigger. IMMEDIATE=next 15m open; STOCH_15M=15m StochRSI K/D cross in reversal direction with K<40 LONG or K>60 SHORT; EMA_CROSS_15M=15m EMA8/21 cross; BREAK_PREV_15M=15m close through previous 15m high/low. Fill at next 15m open.",risk:"Stop 1.5x 15m ATR(14); target 1.5x or 2.25x 15m ATR (1R or 1.5R). Time exit after 1h, 2h or 4h at 15m close. Stop-first if stop and target touched in same bar.",cost:"Both 20 bps and 40 bps round-trip costs; cost deducted from each trade.",split:"All entries from 2026-11-01 onward form common OOS test; Aug-Oct provides warmup and prior sample.",limitations:"15m OHLC cannot resolve intrabar order except conservative stop-first. This is not a 5m test. Trigger parameters are research variants, not production settings."},summary,trades:all};
 fs.mkdirSync("artifacts",{recursive:true});fs.writeFileSync("artifacts/v28-intraday-timing.json",JSON.stringify(report,null,2));console.log("REPORT "+JSON.stringify(report));
}
main().catch(e=>{console.error(e);process.exitCode=1;});
