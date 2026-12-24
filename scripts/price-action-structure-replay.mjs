#!/usr/bin/env node
/**
 * Research-only price-action replay. Kraken public OHLC, closed 4H candles.
 * Levels use only confirmed 2-left/2-right pivots known before the signal bar.
 * Setups: support/resistance rejection; horizontal breakout then retest.
 * Price setups use structural stops and next opposing horizontal level targets.
 * V29 control uses daily EMA8/21 + 4H Stoch RSI, 2xATR stop / 5xATR target.
 */
import fs from "node:fs";
const API="https://api.kraken.com/0/public", MS=14400000;
const SYMBOLS=["BTC","ETH","SOL","HYPE","DOGE","LINK","ZEC","VIRTUAL","NEAR","SUI"];
const COSTS=[0,10,20,40], sleep=ms=>new Promise(r=>setTimeout(r,ms));
const mean=a=>a.length?a.reduce((s,x)=>s+x,0)/a.length:0;
async function get(url){let err;for(let n=0;n<4;n++){try{const r=await fetch(url,{headers:{"User-Agent":"CXSwitch-PriceAction-Research/1.0"},signal:AbortSignal.timeout(20000)});if(!r.ok)throw Error("HTTP "+r.status);const j=await r.json();if(j.error?.length)throw Error(j.error.join(","));return j.result;}catch(e){err=e;await sleep(1000*(n+1));}}throw err;}
function ema(a,p){if(!a.length)return[];const k=2/(p+1),o=[a[0]];for(let i=1;i<a.length;i++)o.push(a[i]*k+o[i-1]*(1-k));return o;}
function daily(cs){const m=new Map();for(const c of cs){const d=new Date(c.t),k=d.toISOString().slice(0,10);if(!m.has(k))m.set(k,[]);m.get(k).push(c);}return [...m.values()].filter(x=>x.length===6).map(x=>({t:x[0].t,close:x[5].c}));}
function ctx(cs){const d=daily(cs);if(d.length<25)return null;const c=d.map(x=>x.close),a=ema(c,8),b=ema(c,21);return{dir:a.at(-1)>b.at(-1)?"LONG":a.at(-1)<b.at(-1)?"SHORT":null};}
function atr(cs,p=14){const tr=[];for(let i=Math.max(1,cs.length-p);i<cs.length;i++){const x=cs[i],q=cs[i-1];tr.push(Math.max(x.h-x.l,Math.abs(x.h-q.c),Math.abs(x.l-q.c)));}return mean(tr);}
function rsi(a){if(a.length<15)return[];let g=0,l=0;for(let i=1;i<=14;i++){let d=a[i]-a[i-1];g+=Math.max(d,0);l+=Math.max(-d,0);}g/=14;l/=14;const o=[l===0?100:100-100/(1+g/l)];for(let i=15;i<a.length;i++){let d=a[i]-a[i-1];g=(g*13+Math.max(d,0))/14;l=(l*13+Math.max(-d,0))/14;o.push(l===0?100:100-100/(1+g/l));}return o;}
function stoch(a){const r=rsi(a),raw=[];for(let i=13;i<r.length;i++){const w=r.slice(i-13,i+1),lo=Math.min(...w),hi=Math.max(...w);raw.push(hi===lo?50:(r[i]-lo)/(hi-lo)*100);}const k=[];for(let i=2;i<raw.length;i++)k.push(mean(raw.slice(i-2,i+1)));return k.at(-1)??50;}
function pivots(cs,i,kind){const out=[],start=Math.max(2,i-180);for(let j=start;j<=i-3;j++){const x=cs[j],v=kind==="H"?x.h:x.l,arr=cs.slice(j-2,j).concat(cs.slice(j+1,j+3));if(kind==="H"?arr.every(y=>v>y.h):arr.every(y=>v<y.l))out.push({p:v,j});}return out;}
function levels(cs,i,kind,a){const ps=pivots(cs,i,kind),clusters=[];for(const p of ps){let cl=clusters.find(x=>Math.abs(x.p-p.p)<=a*.5);if(!cl)clusters.push(cl={p:p.p,n:0,last:p.j});cl.n++;cl.p=(cl.p*(cl.n-1)+p.p)/cl.n;cl.last=p.j;}return clusters.filter(x=>x.n>=2);}
function getLevels(cs,i,a){const price=cs[i].c,s=levels(cs,i,"L",a).filter(x=>x.p<price).sort((x,y)=>y.p-x.p),r=levels(cs,i,"H",a).filter(x=>x.p>price).sort((x,y)=>x.p-y.p);return{s,r};}
function signal(type,cs,i,pending){const b=cs[i],prev=cs[i-1],a=atr(cs.slice(0,i+1));if(!a)return null;const {s,r}=getLevels(cs,i,a),tol=.3*a,buf=.1*a;
 if(type==="support_rejection"){const x=s[0];if(x&&b.l<=x.p+tol&&b.c>x.p+buf&&b.c>b.o)return{dir:"LONG",level:x.p,stop:Math.min(b.l,x.p-.55*a),target:r[0]?.p??b.c+3*(b.c-Math.min(b.l,x.p-.55*a)),setup:type};}
 if(type==="resistance_rejection"){const x=r[0];if(x&&b.h>=x.p-tol&&b.c<x.p-buf&&b.c<b.o)return{dir:"SHORT",level:x.p,stop:Math.max(b.h,x.p+.55*a),target:s[0]?.p??b.c-3*(Math.max(b.h,x.p+.55*a)-b.c),setup:type};}
 if(type==="breakout_retest"){
   if(pending){const age=i-pending.i;if(age>8)return null;const touched=pending.dir==="LONG"?b.l<=pending.level+tol&&b.c>pending.level+buf&&b.c>b.o:b.h>=pending.level-tol&&b.c<pending.level-buf&&b.c<b.o;
     if(touched){const stop=pending.dir==="LONG"?Math.min(b.l,pending.level-.55*a):Math.max(b.h,pending.level+.55*a);const opp=pending.dir==="LONG"?r.find(x=>x.p>pending.level):s.find(x=>x.p<pending.level);const target=opp?.p??(pending.dir==="LONG"?b.c+3*(b.c-stop):b.c-3*(stop-b.c));return{dir:pending.dir,level:pending.level,stop,target,setup:type};}}
   if(!pending){const x=r[0],y=s[0];if(x&&prev.c<=x.p&&b.c>x.p+buf)return{pending:{dir:"LONG",level:x.p,i}};if(y&&prev.c>=y.p&&b.c<y.p-buf)return{pending:{dir:"SHORT",level:y.p,i}};}
 }
 return null;
}
const ret=(d,e,x)=>(d==="LONG"?x-e:e-x)/e*100;
function run(pair,cs,split,variant){const trades=[];let pos=null,pending=null;const warm=cs.findIndex((_,i)=>daily(cs.slice(0,i+1)).length>=25);
 for(let i=Math.max(warm,190);i<cs.length-1;i++){const b=cs[i],hist=cs.slice(0,i+1),a=atr(hist);
  if(pos){const stop=pos.dir==="LONG"?b.l<=pos.stop:b.h>=pos.stop,target=pos.dir==="LONG"?b.h>=pos.target:b.l<=pos.target;if(stop||target){const exit=stop?pos.stop:pos.target;trades.push({...pos,pair,variant,exit,exitT:b.t+MS,reason:stop?"stop":"target",gross:ret(pos.dir,pos.entry,exit)});pos=null;}}
  if(pos)continue;
  let sig=null;
  if(variant==="v29"){const c=ctx(hist),k=stoch(hist.map(x=>x.c));if(c?.dir==="LONG"&&k<20)sig={dir:"LONG",stop:cs[i+1].o-2*a,target:cs[i+1].o+5*a,setup:"v29"};if(c?.dir==="SHORT"&&k>80)sig={dir:"SHORT",stop:cs[i+1].o+2*a,target:cs[i+1].o-5*a,setup:"v29"};}
  else {const x=signal(variant,hist,i,pending);if(x?.pending){pending=x.pending;continue;}if(x){sig=x;pending=null;}else if(pending&&i-pending.i>8)pending=null;}
  if(!sig)continue;const entry=cs[i+1].o;if(!Number.isFinite(sig.stop)||!Number.isFinite(sig.target))continue;
  const risk=Math.abs(entry-sig.stop),reward=Math.abs(sig.target-entry);if(risk<=0||reward/risk<1.2)continue;
  pos={dir:sig.dir,entry,entryT:cs[i+1].t,stop:sig.stop,target:sig.target,level:sig.level??null,setup:sig.setup,rr:reward/risk,dailyAtEntry:ctx(hist)?.dir??null};
 }
 if(pos){const x=cs.at(-1);trades.push({...pos,pair,variant,exit:x.c,exitT:x.t,reason:"end_mark",gross:ret(pos.dir,pos.entry,x.c)});}
 return{pair,split,trades};}
function stats(ts,bps){const rs=ts.map(x=>x.gross-bps/100),w=rs.filter(x=>x>0),l=rs.filter(x=>x<0),gw=w.reduce((a,b)=>a+b,0),gl=-l.reduce((a,b)=>a+b,0);let eq=0,peak=0,dd=0;for(const x of rs){eq+=x;peak=Math.max(peak,eq);dd=Math.max(dd,peak-eq);}return{trades:rs.length,wins:w.length,losses:l.length,winRate:rs.length?+(w.length/rs.length*100).toFixed(2):null,expectancyPct:rs.length?+mean(rs).toFixed(4):null,profitFactor:gl?+(gw/gl).toFixed(3):gw?"Infinity":null,maxDrawdownTradeSequencePct:+dd.toFixed(2),netTradeReturnPct:+rs.reduce((a,b)=>a+b,0).toFixed(2)};}
async function main(){const assets=await get(API+"/AssetPairs"),variants=["v29","support_rejection","resistance_rejection","breakout_retest"],runs=Object.fromEntries(variants.map(x=>[x,[]])),coverage=[];
 for(const sym of SYMBOLS){const base=sym==="BTC"?"XBT":sym==="DOGE"?"XDG":sym,found=Object.entries(assets).filter(([,v])=>v.status==="online"&&[base+"/USD",base+"/USDT"].includes(v.wsname?.toUpperCase())).sort((a,b)=>a[1].wsname.endsWith("/USD")?-1:1)[0];if(!found){console.log("SKIP",sym);continue;}await sleep(1100);const raw=await get(API+"/OHLC?pair="+encodeURIComponent(found[1].altname||found[0])+"&interval=240"),key=Object.keys(raw).find(x=>x!=="last"),now=Date.now(),cs=(raw[key]||[]).map(x=>({t:+x[0]*1000,o:+x[1],h:+x[2],l:+x[3],c:+x[4]})).filter(x=>x.t+MS<=now).sort((a,b)=>a.t-b.t);const warm=cs.findIndex((_,i)=>daily(cs.slice(0,i+1)).length>=25);if(cs.length<200||warm<0){console.log("SKIP",sym,"short history");continue;}const split=cs[warm].t+(cs.at(-1).t-cs[warm].t)*.7;coverage.push({pair:sym,bars:cs.length,from:new Date(cs[0].t).toISOString(),to:new Date(cs.at(-1).t).toISOString(),oosStart:new Date(split).toISOString()});for(const v of variants)runs[v].push(run(sym,cs,split,v));console.log("FETCHED",sym,cs.length);}
 if(coverage.length<5)throw Error("Insufficient pair coverage: "+coverage.length);
 const results=COSTS.map(bps=>({costBps:bps,variants:Object.fromEntries(variants.map(v=>{const ts=runs[v].flatMap(x=>x.trades),oos=runs[v].flatMap(x=>x.trades.filter(t=>t.entryT>=x.split));return[v,{full:stats(ts,bps),oos:stats(oos,bps),oosLong:stats(oos.filter(t=>t.dir==="LONG"),bps),oosShort:stats(oos.filter(t=>t.dir==="SHORT"),bps),oosEarlyAgainstDaily:stats(oos.filter(t=>t.dailyAtEntry&&t.dailyAtEntry!==t.dir),bps)}]}))}));
 const report={generatedAt:new Date().toISOString(),source:"Kraken public 4H OHLC; closed candles only",coverage,methodology:{split:"chronological 70/30 after 25 completed UTC daily candles",fill:"next 4H open",levels:"2-left/2-right confirmed swing pivots, cluster tolerance 0.5 ATR, minimum two touches, last 180 bars",rejection:"touch within 0.3 ATR and close back through level by 0.1 ATR with confirming candle body",breakoutRetest:"close breaks level by 0.1 ATR; retest within eight 4H bars; touch within 0.3 ATR and close back through level by 0.1 ATR",priceStops:"beyond rejection/retest candle or level by at least 0.55 ATR",priceTargets:"nearest opposing confirmed horizontal level; 3R fallback if none; require at least 1.2R",v29:"daily EMA8/21 + 4H Stoch RSI <20/>80; 2x ATR stop, 5x ATR target",execution:"stop-first when stop and target hit in same 4H candle; one open trade per pair; isolated pair replay",costs:"0/10/20/40 bps round-trip",limitations:"not portfolio simulation; OHLC cannot model intrabar order, spread, funding, impact or actual slippage"},results,tradeRecords:Object.fromEntries(variants.map(v=>[v,runs[v].flatMap(x=>x.trades)]))};
 fs.mkdirSync("artifacts",{recursive:true});fs.writeFileSync("artifacts/price-action-structure-replay.json",JSON.stringify(report,null,2));console.log("PRICE_ACTION_REPORT_START");console.log(JSON.stringify(report));console.log("PRICE_ACTION_REPORT_END");}
main().catch(e=>{console.error(e);process.exitCode=1;});
