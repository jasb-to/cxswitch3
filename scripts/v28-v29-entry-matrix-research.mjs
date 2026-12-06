#!/usr/bin/env node
// Research-only V28/V29 entry matrix. No production imports or writes.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import {execFileSync} from "node:child_process";
const SYMBOLS=["BTCUSDT","ETHUSDT","SOLUSDT","DOGEUSDT","LINKUSDT","ZECUSDT","NEARUSDT","SUIUSDT","VIRTUALUSDT","HYPEUSDT"];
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
HYPEUSDT:"437d19bbdf66efa5e59cc62413a929f4b3d9172689d653b32542698f304246ae"};
const I4=14400000,DAY=86400000,STOP=2,TARGET=5,COSTS=[0,20,40];
const mean=a=>a.length?a.reduce((x,y)=>x+y,0)/a.length:0;
const median=a=>{if(!a.length)return null;const s=[...a].sort((x,y)=>x-y);return s[Math.floor(s.length/2)];};
const round=(x,n=4)=>Number.isFinite(x)?+x.toFixed(n):null;
function monthRange(){const a=[];for(let y=2021,m=1;y<2027||(y===2027&&m<=0);){a.push(y+"-"+String(m).padStart(2,"0"));m++;if(m===13){m=1;y++;}if(y===2026&&m===12)break;}return a;}
async function load(symbol){
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),"cx-matrix-")),rows=[],status=[];
 for(const mo of monthRange()){
  const file=symbol+"-4h-"+mo+".zip",url="https://data.binance.vision/data/spot/monthly/klines/"+symbol+"/4h/"+file;
  try{const res=await fetch(url,{signal:AbortSignal.timeout(45000)});if(res.status===404){status.push({mo,missing:true});continue;}if(!res.ok)throw Error("HTTP "+res.status);
   fs.writeFileSync(path.join(tmp,file),Buffer.from(await res.arrayBuffer()));
   const csv=execFileSync("unzip",["-p",path.join(tmp,file)],{encoding:"utf8",maxBuffer:100*1024*1024});
   for(const line of csv.trim().split(/\r?\n/)){const v=line.split(",");if(v.length<6)continue;let t=+v[0];if(t>1e14)t=Math.floor(t/1000);const c={timestamp:t,open:+v[1],high:+v[2],low:+v[3],close:+v[4],volume:+v[5]};if(Number.isFinite(t)&&[c.open,c.high,c.low,c.close,c.volume].every(Number.isFinite)&&c.close>0&&c.high>=c.low&&t%I4===0)rows.push(c);}
   fs.rmSync(path.join(tmp,file),{force:true});status.push({mo,ok:true});
  }catch(e){status.push({mo,error:String(e).slice(0,100)});}
 }
 fs.rmSync(tmp,{recursive:true,force:true});rows.sort((a,b)=>a.timestamp-b.timestamp);const bars=[];for(const c of rows)if(!bars.length||bars.at(-1).timestamp!==c.timestamp)bars.push(c);
 const canonical=bars.map(c=>[c.timestamp,c.open,c.high,c.low,c.close,c.volume].join(",")).join("\n");
 const hash=crypto.createHash("sha256").update(canonical).digest("hex");
 return {bars,coverage:{symbol,bars:bars.length,from:bars[0]?new Date(bars[0].timestamp).toISOString():null,to:bars.at(-1)?new Date(bars.at(-1).timestamp).toISOString():null,sha256:hash,expectedHash:EXPECTED[symbol],hashMatch:hash===EXPECTED[symbol],monthsAvailable:status.filter(x=>x.ok).length,monthsMissing:status.filter(x=>x.missing).length,errors:status.filter(x=>x.error).slice(0,4)}};
}
function ema(a,p){if(!a.length)return[];const o=[a[0]],k=2/(p+1);for(let i=1;i<a.length;i++)o.push(a[i]*k+o[i-1]*(1-k));return o;}
function rsiSeries(c,p=14){const out=Array(c.length).fill(null);if(c.length<=p)return out;let g=0,l=0;for(let i=1;i<=p;i++){const d=c[i]-c[i-1];if(d>0)g+=d;else l-=d;}g/=p;l/=p;out[p]=l===0?100:100-100/(1+g/l);for(let i=p+1;i<c.length;i++){const d=c[i]-c[i-1];g=(g*(p-1)+Math.max(d,0))/p;l=(l*(p-1)+Math.max(-d,0))/p;out[i]=l===0?100:100-100/(1+g/l);}return out;}
function stoch(c){const r=rsiSeries(c),raw=Array(c.length).fill(null),k=Array(c.length).fill(null),d=Array(c.length).fill(null);for(let i=27;i<c.length;i++){const w=r.slice(i-13,i+1);if(w.some(x=>x===null))continue;const lo=Math.min(...w),hi=Math.max(...w);raw[i]=hi===lo?50:(r[i]-lo)/(hi-lo)*100;}for(let i=29;i<c.length;i++){const w=raw.slice(i-2,i+1);if(w.every(Number.isFinite))k[i]=round(mean(w),1);}for(let i=31;i<c.length;i++){const w=k.slice(i-2,i+1);if(w.every(Number.isFinite))d[i]=round(mean(w),1);}return{k,d};}
function dailyTrend(bars){const by=new Map();for(const b of bars){const t=Math.floor(b.timestamp/DAY)*DAY;const x=by.get(t)||{timestamp:t,close:b.close,count:0};x.close=b.close;x.count++;by.set(t,x);}const days=[...by.values()].filter(x=>x.count===6);const c=days.map(x=>x.close),e8=ema(c,8),e21=ema(c,21),map=new Map();for(let i=0;i<days.length;i++)map.set(days[i].timestamp+DAY,{dir:e8[i]>e21[i]?"LONG":e8[i]<e21[i]?"SHORT":null,e8:e8[i],e21:e21[i]});let p=0;const out=Array(bars.length).fill(null);for(let i=0;i<bars.length;i++){while(p+1<days.length&&days[p+1].timestamp+DAY<=bars[i].timestamp+I4)p++;const x=map.get(days[p]?.timestamp+DAY);if(x&&days[p].timestamp+DAY<=bars[i].timestamp+I4)out[i]=x;}return out;}
function atr(b,i){if(i<14)return null;const a=[];for(let j=i-13;j<=i;j++){const x=b[j],p=b[j-1];a.push(Math.max(x.high-x.low,Math.abs(x.high-p.close),Math.abs(x.low-p.close)));}return mean(a);}
function pivots(b,end,dir){const ps=[];const start=Math.max(0,end-90*6);for(let i=start+3;i<=end-3;i++){let yes=true;for(let j=i-3;j<=i+3;j++){if(j===i)continue;if(dir==="LONG"?b[j].low<=b[i].low:b[j].high>=b[i].high){yes=false;break;}}if(yes)ps.push({x:i,y:dir==="LONG"?b[i].low:b[i].high});}return ps.slice(-5);}
function lineAt(ps,x){if(ps.length<3)return null;const mx=mean(ps.map(p=>p.x)),my=mean(ps.map(p=>p.y));let num=0,den=0;for(const p of ps){num+=(p.x-mx)*(p.y-my);den+=(p.x-mx)**2;}if(!den)return null;const m=num/den;return my-m*mx+m*x;}
function features(bars){const c=bars.map(x=>x.close),sd=stoch(c),dt=dailyTrend(bars),out=[];for(let i=40;i<bars.length-1;i++){const dir=dt[i]?.dir;if(!dir||!Number.isFinite(sd.k[i])||!Number.isFinite(sd.d[i])){out.push(null);continue;}const ps=pivots(bars,i,dir),tl=lineAt(ps,i),price=bars[i].close,near=tl!==null&&Math.abs(price-tl)/tl<.012,ext=dir==="LONG"?sd.k[i]<20:sd.k[i]>80,turn=dir==="LONG"?sd.k[i]>sd.d[i]:sd.k[i]<sd.d[i];const fresh=i>0&&Number.isFinite(sd.k[i-1])&&Number.isFinite(sd.d[i-1])&&(dir==="LONG"?sd.k[i-1]<=sd.d[i-1]&&sd.k[i]>sd.d[i]&&sd.k[i]>sd.k[i-1]:sd.k[i-1]>=sd.d[i-1]&&sd.k[i]<sd.d[i]&&sd.k[i]<sd.k[i-1]);let recentCross=false;for(let j=Math.max(1,i-3);j<=i;j++)if(Number.isFinite(sd.k[j])&&Number.isFinite(sd.d[j])&&Number.isFinite(sd.k[j-1])&&Number.isFinite(sd.d[j-1])&&(dir==="LONG"?sd.k[j-1]<=sd.d[j-1]&&sd.k[j]>sd.d[j]&&sd.k[j]>sd.k[j-1]:sd.k[j-1]>=sd.d[j-1]&&sd.k[j]<sd.d[j]&&sd.k[j]<sd.k[j-1]))recentCross=true;out.push({dir,k:sd.k[i],d:sd.d[i],near,ext,turn,fresh,recentCross,tl,ps:ps.length});}return out;}
function signals(f,variant){const a=[];for(let i=40;i<f.length;i++){const x=f[i];if(!x)continue;let ok=false,type="ENTRY_1";if(variant==="V29")ok=x.ext;else if(variant==="V28_ENTRY1")ok=x.near&&x.ext;else if(variant==="V28_ENTRY1_ENTRY2"){if(x.near&&x.ext)ok=true;else if(x.near&&x.turn&&!x.ext){ok=true;type="ENTRY_2";}}else if(variant==="V29_CROSS_FILTER")ok=x.ext&&x.fresh;else if(variant==="V29_CROSS_SECOND"){if(x.ext)ok=true;else if(x.recentCross){ok=true;type="CROSS_ENTRY_2";}}if(ok)a.push({i,dir:x.dir,type});}return a;}
function replay(pair,b,ss,variant){const trades=[];let pos=null;for(let i=40;i<b.length-1;i++){const x=b[i];if(pos){const sl=pos.dir==="LONG"?x.low<=pos.stop:x.high>=pos.stop,tp=pos.dir==="LONG"?x.high>=pos.tp:x.low<=pos.tp;if(sl||tp){const px=sl?pos.stop:pos.tp,why=sl?"SL":"TP";trades.push({pair,variant,dir:pos.dir,type:pos.type,entryTime:b[pos.ei].timestamp,exitTime:x.timestamp,reason:why,r:pos.dir==="LONG"?(px-pos.entry)/pos.risk:(pos.entry-px)/pos.risk,hold:i-pos.ei+1});pos=null;}}if(pos)continue;const s=ss.find(z=>z.i===i);if(!s)continue;const a=atr(b,i),entry=b[i+1].open;if(!(a>0&&entry>0))continue;pos={dir:s.dir,type:s.type,ei:i+1,entry,risk:STOP*a,stop:s.dir==="LONG"?entry-STOP*a:entry+STOP*a,tp:s.dir==="LONG"?entry+TARGET*a:entry-TARGET*a};}return trades;}
function calc(ts,bps){const rr=ts.map(t=>t.r-(bps/10000)/(t.riskPct??1));const w=rr.filter(x=>x>0),l=rr.filter(x=>x<0),gw=w.reduce((a,b)=>a+b,0),gl=-l.reduce((a,b)=>a+b,0);let eq=0,peak=0,dd=0;for(const r of rr){eq+=r;peak=Math.max(peak,eq);dd=Math.max(dd,peak-eq);}return{trades:rr.length,wins:w.length,winRate:round(w.length/Math.max(1,rr.length)*100,2),expectancyR:round(mean(rr)),profitFactor:gl?round(gw/gl,3):null,netR:round(rr.reduce((a,b)=>a+b,0),2),sequentialMaxDD_R:round(dd,2)};}
function costAdjusted(ts,bps){return ts.map(t=>({...t,riskPct:1,netR:t.r-(bps/10000)/(t.riskPct??1)}));}
async function main(){const coverage=[],ledger=[],byVariant={};for(const v of ["V29","V28_ENTRY1","V28_ENTRY1_ENTRY2","V29_CROSS_FILTER","V29_CROSS_SECOND"])byVariant[v]=[];for(const sym of SYMBOLS){const {bars,coverage:c}=await load(sym);coverage.push(c);console.log("DATA",sym,bars.length,c.hashMatch?"HASH_MATCH":"HASH_MISMATCH",c.sha256);if(bars.length<100)continue;const f=features(bars);for(const v of Object.keys(byVariant)){const ss=signals(f,v),tr=replay(sym.replace("USDT",""),bars,ss,v);byVariant[v].push(...tr);ledger.push(...tr);console.log("PAIR",sym,v,"signals",ss.length,"trades",tr.length);}}
const results={};for(const [v,ts] of Object.entries(byVariant)){results[v]={all:Object.fromEntries(COSTS.map(b=>[b+"bps",calc(ts,b)])),yearly:{}};for(const yr of [2021,2022,2023,2024,2025,2026]){const q=ts.filter(t=>new Date(t.entryTime).getUTCFullYear()===yr);results[v].yearly[yr]=calc(q,20);}results[v].entryTypes={};for(const type of [...new Set(ts.map(t=>t.type))])results[v].entryTypes[type]=calc(ts.filter(t=>t.type===type),20);}
const report={generatedAt:new Date().toISOString(),researchOnly:true,source:"Binance Vision public Spot monthly 4H klines",coverage,coverageHashMatches:coverage.filter(x=>x.hashMatch).length,coverageHashMismatches:coverage.filter(x=>!x.hashMatch).map(x=>({symbol:x.symbol,expected:x.expectedHash,actual:x.sha256})),methodology:{daily:"completed UTC days with six 4H bars, EMA8/21 seeded first close",stoch:"Wilder RSI14, Stoch14, SMA3 K and D; RSI and K rounded one decimal",entry:"next 4H open",exit:"2x ATR14 stop / 5x ATR14 target, stop-first, one open position per pair, no fees in price fill",V28:"ENTRY_1=near fitted 4H swing-pivot trendline (<1.2%) + K extreme; ENTRY_2=near trendline + directional K/D state and not extreme. Trendline is stateless rolling 90-day reconstruction, not production KV cache replay; hysteresis not reproduced.",cross:"strict same-bar K/D crossover requires prior K/D ordering reversal plus K momentum; CROSS_SECOND permits fresh cross in current or prior 3 closed bars."},results,tradeCount:ledger.length,trades:ledger};
fs.mkdirSync("artifacts",{recursive:true});fs.writeFileSync("artifacts/v28-v29-entry-matrix.json",JSON.stringify(report));console.log("SUMMARY",JSON.stringify({coverageHashMatches:report.coverageHashMatches,coverage:coverage.map(x=>({symbol:x.symbol,bars:x.bars,hashMatch:x.hashMatch})),results,tradeCount:ledger.length}));
}
main().catch(e=>{console.error(e);process.exit(1);});
