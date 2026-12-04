/**
 * V28-era countertrend reversal observer.
 *
 * Research/shadow only: this module returns a candidate for logging and must
 * never be wired into V29 signal dispatch, active-position management, or alerts.
 * Rules are reconstructed from the historical REVERSAL_LONG/REVERSAL_SHORT code.
 */
export interface ReversalWatchCandle {
  timestamp:number; open:number; high:number; low:number; close:number; volume:number;
}
export interface V28ReversalWatchCandidate {
  strategy:"V28_REVERSAL_WATCH";
  pair:string;
  direction:"LONG"|"SHORT";
  dailyDirection:"LONG"|"SHORT";
  closed4hTimestamp:number;
  referencePrice:number;
  trendlinePrice:number;
  trendlineDistancePct:number;
  trendlineSlope:number;
  stochK:number;
  stochD:number;
  rsi:number;
  atr14:number;
  stop:number;
  target:number;
  stopAtrMultiple:2;
  targetAtrMultiple:1.5;
  rewardRisk:number;
  reason:string;
}
const mean=(xs:number[])=>xs.length?xs.reduce((a,b)=>a+b,0)/xs.length:0;
function ema(xs:number[],period:number):number[]{
  if(!xs.length)return[];
  const alpha=2/(period+1),out=[xs[0]];
  for(let i=1;i<xs.length;i++)out.push(xs[i]*alpha+out[i-1]*(1-alpha));
  return out;
}
function rsiSeries(xs:number[],period=14):number[]{
  if(xs.length<period+1)return[];
  let gains=0,losses=0;
  for(let i=1;i<=period;i++){const d=xs[i]-xs[i-1];if(d>0)gains+=d;else losses-=d;}
  let avgGain=gains/period,avgLoss=losses/period;
  const out=[avgLoss===0?100:100-100/(1+avgGain/avgLoss)];
  for(let i=period+1;i<xs.length;i++){
    const d=xs[i]-xs[i-1];
    avgGain=(avgGain*(period-1)+Math.max(d,0))/period;
    avgLoss=(avgLoss*(period-1)+Math.max(-d,0))/period;
    out.push(avgLoss===0?100:100-100/(1+avgGain/avgLoss));
  }
  return out.map(x=>Math.round(x*10)/10);
}
function stochRsi(xs:number[]):{k:number;d:number}{
  const rv=rsiSeries(xs),raw:number[]=[];
  for(let i=13;i<rv.length;i++){
    const w=rv.slice(i-13,i+1),lo=Math.min(...w),hi=Math.max(...w);
    raw.push(hi===lo?50:(rv[i]-lo)/(hi-lo)*100);
  }
  const k:number[]=[];
  for(let i=2;i<raw.length;i++)k.push(mean(raw.slice(i-2,i+1)));
  return{k:Math.round((k.at(-1)??50)*10)/10,d:Math.round(mean(k.slice(-3))*10)/10};
}
function aggregateDaily(c4:ReversalWatchCandle[]):ReversalWatchCandle[]{
  const groups=new Map<string,ReversalWatchCandle[]>();
  for(const c of c4){const key=new Date(c.timestamp).toISOString().slice(0,10);const group=groups.get(key)??[];group.push(c);groups.set(key,group);}
  return [...groups.values()].filter(g=>g.length===6).map(g=>({
    timestamp:g[0].timestamp,open:g[0].open,high:Math.max(...g.map(x=>x.high)),
    low:Math.min(...g.map(x=>x.low)),close:g.at(-1)!.close,volume:g.reduce((s,x)=>s+x.volume,0)
  }));
}
function atr14(c:ReversalWatchCandle[]):number{
  const tr:number[]=[];
  for(let i=Math.max(1,c.length-14);i<c.length;i++){
    const x=c[i],p=c[i-1];
    tr.push(Math.max(x.high-x.low,Math.abs(x.high-p.close),Math.abs(x.low-p.close)));
  }
  return mean(tr);
}
function legacyTrendline(c:ReversalWatchCandle[],dailyDirection:"LONG"|"SHORT"){
  // Historical reversal line: highs for bullish daily trend (descending resistance),
  // lows for bearish daily trend (ascending support); two bars on either side confirm.
  const useHigh=dailyDirection==="LONG",pivots:{index:number;price:number}[]=[];
  for(let i=2;i<c.length-2;i++){
    const price=useHigh?c[i].high:c[i].low;let confirmed=true;
    for(let j=1;j<=2;j++){
      if(useHigh?(price<=c[i-j].high||price<=c[i+j].high):(price>=c[i-j].low||price>=c[i+j].low))confirmed=false;
    }
    if(confirmed)pivots.push({index:i,price});
  }
  const points=pivots.slice(-5);if(points.length<2)return null;
  const n=points.length,sx=points.reduce((s,p)=>s+p.index,0),sy=points.reduce((s,p)=>s+p.price,0);
  const sxy=points.reduce((s,p)=>s+p.index*p.price,0),sx2=points.reduce((s,p)=>s+p.index*p.index,0);
  const denominator=n*sx2-sx*sx;if(!denominator)return null;
  const slope=(n*sxy-sx*sy)/denominator,intercept=(sy-slope*sx)/n;
  if(useHigh?slope>=0:slope<=0)return null;
  return{slope,price:slope*(c.length-1)+intercept};
}
export function evaluateV28ReversalWatch(pair:string,candles:ReversalWatchCandle[]):V28ReversalWatchCandidate|null{
  const c=[...candles].sort((a,b)=>a.timestamp-b.timestamp);
  if(c.length<60)return null;
  const daily=aggregateDaily(c);if(daily.length<25)return null;
  const dailyCloses=daily.map(x=>x.close),e8=ema(dailyCloses,8).at(-1)!,e21=ema(dailyCloses,21).at(-1)!;
  const dailyDirection=e8>e21?"LONG":e8<e21?"SHORT":null;if(!dailyDirection)return null;
  const last=c.at(-1)!,closes=c.map(x=>x.close),st=stochRsi(closes),rv=rsiSeries(closes).at(-1)??50;
  const line=legacyTrendline(c,dailyDirection);if(!line||!(line.price>0))return null;
  const distance=Math.abs(last.close-line.price)/Math.max(last.close,1);
  if(distance>0.012)return null;
  const direction=dailyDirection==="LONG"?"SHORT":"LONG";
  const stochTurn=dailyDirection==="LONG"?st.k>80&&st.k<st.d:st.k<20&&st.k>st.d;
  if(!stochTurn)return null;
  const e21_4h=ema(closes,21).at(-1)??last.close;
  const exhausted=direction==="LONG"
    ? st.k>=95||rv>=78||last.close>e21_4h*1.03
    : st.k<=5||rv<=22||last.close<e21_4h*0.97;
  if(exhausted)return null;
  const volatility=atr14(c);if(!(volatility>0))return null;
  // Historical replay used a 2x ATR stop and a 1.5x ATR first target.
  // This is 0.75R reward/risk, not 1.5R.
  const referencePrice=last.close,stop=direction==="LONG"?referencePrice-2*volatility:referencePrice+2*volatility;
  const target=direction==="LONG"?referencePrice+1.5*volatility:referencePrice-1.5*volatility;
  return{
    strategy:"V28_REVERSAL_WATCH",pair,direction,dailyDirection,closed4hTimestamp:last.timestamp,
    referencePrice,trendlinePrice:line.price,trendlineDistancePct:distance*100,trendlineSlope:line.slope,
    stochK:st.k,stochD:st.d,rsi:rv,atr14:volatility,stop,target,stopAtrMultiple:2,targetAtrMultiple:1.5,
    rewardRisk:0.75,reason:"Opposing 2-bar-confirmed 4H pivot trendline within 1.2% + countertrend Stoch RSI turn; historical exhaustion checks passed"
  };
}

export interface V28ReversalShadowTrade {
  id:string; pair:string; direction:"LONG"|"SHORT"; dailyDirection:"LONG"|"SHORT";
  signalCandleTimestamp:number; entryCandleTimestamp:number; entry:number; stop:number; target:number;
  atr14:number; trendlinePrice:number; trendlineDistancePct:number; stochK:number; stochD:number;
  status:"ACTIVE"|"TP_HIT"|"SL_HIT"; exit?:number; exitTimestamp?:number; exitReason?:string; netReturnPct?:number;
}
export interface V28ReversalShadowState {
  lastSignalCandleTimestamp:number;
  active:V28ReversalShadowTrade|null;
  closedTrades:V28ReversalShadowTrade[];
  skippedEntries:number;
}
export function emptyV28ReversalShadowState():V28ReversalShadowState{
  return{lastSignalCandleTimestamp:0,active:null,closedTrades:[],skippedEntries:0};
}
/** Advance a separate paper-only position using completed 4H candles. */
export function advanceV28ReversalShadow(
  state:V28ReversalShadowState,
  candles:ReversalWatchCandle[],
  candidate:V28ReversalWatchCandidate|null,
  nextOpen?:{timestamp:number;open:number;high:number;low:number}
):{state:V28ReversalShadowState;event:string|null}{
  const next:V28ReversalShadowState={
    lastSignalCandleTimestamp:Number(state?.lastSignalCandleTimestamp??0),
    active:state?.active?{...state.active}:null,
    closedTrades:[...(state?.closedTrades??[])],
    skippedEntries:Number(state?.skippedEntries??0)
  };
  const bars=[...candles].sort((a,b)=>a.timestamp-b.timestamp);
  if(next.active){
    for(const bar of bars.filter(x=>x.timestamp>=next.active!.entryCandleTimestamp)){
      const stopHit=next.active.direction==="LONG"?bar.low<=next.active.stop:bar.high>=next.active.stop;
      const targetHit=next.active.direction==="LONG"?bar.high>=next.active.target:bar.low<=next.active.target;
      if(!stopHit&&!targetHit)continue;
      const stopFirst=stopHit;
      const exit=stopFirst?next.active.stop:next.active.target;
      const netReturnPct=((exit-next.active.entry)/next.active.entry*100)*(next.active.direction==="LONG"?1:-1)-0.20;
      const closed:V28ReversalShadowTrade={...next.active,status:stopFirst?"SL_HIT":"TP_HIT",exit,exitTimestamp:bar.timestamp+4*60*60*1000,exitReason:stopFirst?"stop_first":"target",netReturnPct};
      next.closedTrades=[...next.closedTrades,closed].slice(-50);
      next.active=null;
      return{state:next,event:`closed ${closed.status} ${closed.pair} ${closed.direction} netPct=${netReturnPct.toFixed(3)}`};
    }
    return{state:next,event:null};
  }
  if(!candidate||candidate.closed4hTimestamp<=next.lastSignalCandleTimestamp)return{state:next,event:null};
  next.lastSignalCandleTimestamp=candidate.closed4hTimestamp;
  if(!nextOpen||!Number.isFinite(nextOpen.open)||nextOpen.open<=0){
    next.skippedEntries++;
    return{state:next,event:`skipped ${candidate.pair} missing_next_4h_open`};
  }
  const entry=nextOpen.open,stop=candidate.direction==="LONG"?entry-2*candidate.atr14:entry+2*candidate.atr14;
  const target=candidate.direction==="LONG"?entry+1.5*candidate.atr14:entry-1.5*candidate.atr14;
  const stopTouched=candidate.direction==="LONG"?nextOpen.low<=stop:nextOpen.high>=stop;
  const targetTouched=candidate.direction==="LONG"?nextOpen.high>=target:nextOpen.low<=target;
  if(stopTouched||targetTouched){
    next.skippedEntries++;
    return{state:next,event:`skipped ${candidate.pair} next_4h_candle_already_touched_${stopTouched?"stop":"target"}`};
  }
  next.active={
    id:`V28RW_${candidate.pair}_${candidate.direction}_${candidate.closed4hTimestamp}`,
    pair:candidate.pair,direction:candidate.direction,dailyDirection:candidate.dailyDirection,
    signalCandleTimestamp:candidate.closed4hTimestamp,entryCandleTimestamp:nextOpen.timestamp,
    entry,stop,target,atr14:candidate.atr14,trendlinePrice:candidate.trendlinePrice,
    trendlineDistancePct:candidate.trendlineDistancePct,stochK:candidate.stochK,stochD:candidate.stochD,status:"ACTIVE"
  };
  return{state:next,event:`opened ${candidate.pair} ${candidate.direction} entry=${entry} stop=${stop} target=${target} target=1.5ATR stop=2ATR RR=0.75`};
}
