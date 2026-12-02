// lib/strategy.ts — v28 "Trendline Break: StochRSI Timing + Position Build"
// ============================================================
// Architecture: stateful trendline, TV-exact StochRSI
// EXIT: Stoch extreme opposite (matches chart)
// ALERTS: ENTRY_1 and ENTRY_2

import { getTrendlineState, setTrendlineState, getHysteresisState, setHysteresisState } from "./state";

export interface Candle {
  timestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface Signal {
 id:string; pair:string; direction:"LONG"|"SHORT";
 type:"ENTRY_1"|"ENTRY_2"|"REVERSAL_SHORT"|"REVERSAL_LONG";
 orderType?:"MARKET"|"LIMIT";
 signalClass:"TREND"|"REVERSAL"; sizeMultiplier:0.25|0.5|1;
 entry:number; stop:number; tp1:number; tp2:number; rr:number;
 adx:number; rsi:number; stochK:number; stochD:number; expectedMove:number;
 reason:string; timestamp:number; version:number; context?:{regime?:RegimeState;trendlinePrice?:number;momentumAligned?:boolean|null;fourHDirection?:Direction|null;dailyDirection?:Direction|null;entry1Direction?:Direction|null;closed4hTimestamp?:number};
}

export interface Entry1State { pair:string; direction:"LONG"|"SHORT"; entry:number; timestamp:number; context?:any; }
export interface BreakoutRecord { direction:"LONG"|"SHORT"; price:number; timestamp:number; candleIndex:number; }
export interface SignalResult {
  signal?: Signal;
  market?: any;
  debug: string[];
  breakoutRecord?: BreakoutRecord;
}

export function priceRound(price:number):number {
 const decimals=price>1000?2:price>1?3:price>0.1?4:6;
 return Number(price.toFixed(decimals));
}

export const CURRENT_SIGNAL_VERSION = 28;
const MIN_RR = 1.5;
const TP2_ATR_MULTIPLIER = 4;
const MAX_LEVERAGE = 15;
const MAINTENANCE_MARGIN_RATE = 0.01;
type Direction="LONG"|"SHORT";
export type RegimeStrength="HIGH"|"MED"|"LOW";
export type RegimeState="BULL_HIGH"|"BULL_MED"|"BULL_LOW"|"CHOP"|"BEAR_LOW"|"BEAR_MED"|"BEAR_HIGH";
export interface ComputedRegime {
  state:RegimeState; direction:Direction|null; sizeMultiplier:0|0.5|1;
  price:number; e21:number; e8:number; e5:number; e13:number; spread:number; spread3:number; spreadDelta:number;
  strength:RegimeStrength|"NEUTRAL";
}
export function computeRegime(c:Candle[]):ComputedRegime {
  const bars=[...c];
  const d=aggregateTo1D(bars),closes=d.map(x=>x.close);
  const neutral:ComputedRegime={state:"CHOP",direction:null,sizeMultiplier:0,price:closes.at(-1)??0,e21:0,e8:0,e5:0,e13:0,spread:0,spread3:0,spreadDelta:0,strength:"NEUTRAL"};
  if(closes.length<22)return neutral;
  // Regime classification and size are macro EMA8/21 based. EMA5/13 is reserved for ENTRY_1 and 4H trade management.
  const e8s=ema(closes,8),e21s=ema(closes,21);
  const price=closes.at(-1)!,e8=e8s.at(-1)!,e21=e21s.at(-1)!;
  const aboveE21=price>e21,emaStack=e8>e21?"BULL":"BEAR";
  const spread=(e8-e21)/price*100;
  const spread3=closes.length>=25?(e8s.at(-4)!-e21s.at(-4)!)/closes.at(-4)!*100:spread;
  const spreadDelta=spread-spread3;
  let strength:RegimeStrength;
  if(Math.abs(spreadDelta)<0.05)strength="MED";
  else if((emaStack==="BULL"&&spreadDelta>0)||(emaStack==="BEAR"&&spreadDelta<0))strength="HIGH";
  else strength="LOW";
  let state:RegimeState;
  if(emaStack==="BULL"&&aboveE21)state=("BULL_"+strength) as RegimeState;
  else if(emaStack==="BEAR"&&!aboveE21)state=("BEAR_"+strength) as RegimeState;
  else state="CHOP";
  const direction:Direction|null=state.startsWith("BULL")?"LONG":state.startsWith("BEAR")?"SHORT":null;
  const sizeMultiplier:0|0.5|1=strength==="LOW"||state==="CHOP"?0.5:1;
  return{state,direction,sizeMultiplier,price,e21,e8,e5:e8,e13:e21,spread,spread3,spreadDelta,strength:direction?strength:"NEUTRAL"};
}

export function getStochHistoryPointCount(closes:number[]):number{return Math.max(0,rsiSeries(closes).length-17);}

// --- STATEFUL TRENDLINE STORE ---
interface TrendlineState {
  slope: number;
  intercept: number;
  pivots: { index: number; price: number; timestamp: number }[];
  lastUpdated: number;
  direction: "LONG" | "SHORT";
}

const trendlineStore: Map<string, TrendlineState> = new Map();
interface HysteresisState {
  lastSignalType: "ENTRY_1" | "ENTRY_2";
  lastSignalPrice: number;
  lastSignalCandleTimestamp: number;
  exhaustionDirection?: "LONG" | "SHORT";
  exhaustionSetAt?: number;
}
const hysteresisStore: Map<string, HysteresisState> = new Map();
const HYSTERESIS_BAND = 0.005;
function isHysteresisBlocked(pair:string,type:"ENTRY_1"|"ENTRY_2",price:number,candleTimestamp:number):boolean {
 const previous=hysteresisStore.get(pair);
 if(!previous||previous.lastSignalType!==type||previous.lastSignalCandleTimestamp>candleTimestamp||previous.lastSignalPrice<=0)return false;
 const age=candleTimestamp-previous.lastSignalCandleTimestamp;
 if(age>24*60*60*1000)return false;
 return Math.abs(price-previous.lastSignalPrice)/previous.lastSignalPrice<HYSTERESIS_BAND;
}
export function setHysteresis(pair:string,type:"ENTRY_1"|"ENTRY_2",price:number,candleTimestamp:number):void {
 const previous=hysteresisStore.get(pair);
 hysteresisStore.set(pair,{
   lastSignalType:type,lastSignalPrice:price,lastSignalCandleTimestamp:candleTimestamp,
   exhaustionDirection:previous?.exhaustionDirection,exhaustionSetAt:previous?.exhaustionSetAt
 });
}
export function setExhaustionLock(pair:string,direction:"LONG"|"SHORT",timestamp:number):void {
 const previous=hysteresisStore.get(pair);
 hysteresisStore.set(pair,{
   lastSignalType:previous?.lastSignalType??"ENTRY_1",
   lastSignalPrice:previous?.lastSignalPrice??0,
   lastSignalCandleTimestamp:previous?.lastSignalCandleTimestamp??0,
   exhaustionDirection:direction,exhaustionSetAt:timestamp
 });
}
function isExhaustionBlocked(pair:string,direction:"LONG"|"SHORT",stochK:number):boolean {
 const previous=hysteresisStore.get(pair);
 if(!previous?.exhaustionDirection)return false;
 const stillExtreme=previous.exhaustionDirection==="LONG"?stochK<20:stochK>80;
 if(previous.exhaustionDirection!==direction||!stillExtreme){
   hysteresisStore.set(pair,{...previous,exhaustionDirection:undefined,exhaustionSetAt:undefined});
   return false;
 }
 return true;
}

// --- KV PERSISTENCE (serverless-safe) ---

export async function loadTrendlinesFromKV(): Promise<void> {
  const state = await getTrendlineState();
  trendlineStore.clear();
  // Preserve already track-scoped keys. Legacy pair:DIRECTION keys have no track
  // metadata, so seed both tracks from the same prior cache entry; subsequent
  // calculations and writes are isolated by track.
  const selected = new Map<string, { data: unknown; priority: number; updated: number }>();
  for (const [key, data] of Object.entries(state)) {
    const trackSpecific = key.match(/^(.*):(FAST|MACRO):(LONG|SHORT)$/);
    const legacyDirection = key.match(/^(.*):(LONG|SHORT)$/);
    const updated = Number((data as any)?.lastUpdated ?? 0);
    if (trackSpecific) {
      const previous = selected.get(key);
      if (!previous || previous.priority < 2 || (previous.priority === 2 && updated > previous.updated)) {
        selected.set(key, { data, priority: 2, updated });
      }
    } else if (legacyDirection) {
      for (const track of ["FAST", "MACRO"] as const) {
        const migratedKey = `${legacyDirection[1]}:${track}:${legacyDirection[2]}`;
        const previous = selected.get(migratedKey);
        if (!previous || (previous.priority === 1 && updated > previous.updated)) {
          selected.set(migratedKey, { data, priority: 1, updated });
        }
      }
    }
  }
  for (const [key, value] of selected) trendlineStore.set(key, value.data as TrendlineState);
  const h=await getHysteresisState(); hysteresisStore.clear();
  for(const [pair,data] of Object.entries(h)) hysteresisStore.set(pair,data as HysteresisState);
}

export async function saveTrendlinesToKV(): Promise<void> {
  const state: Record<string, any> = {};
  for (const [key, data] of trendlineStore.entries()) {
    state[key] = data;
  }
  await setTrendlineState(state);
  const h:Record<string,HysteresisState>={}; for(const [pair,data] of hysteresisStore.entries())h[pair]=data;
  await setHysteresisState(h);
}

function avg(arr: number[]): number {
  if (!arr.length) return 0;
  return arr.reduce((a, b) => a + b, 0) / arr.length;
}

// --- RSI (TradingView exact — Wilder smoothed) ---
function rsi(closes: number[], period: number = 14): number {
  if (closes.length < period + 1) return 50;
  
  let avgGain = 0;
  let avgLoss = 0;
  
  for (let i = 1; i <= period; i++) {
    const change = closes[i] - closes[i - 1];
    if (change > 0) avgGain += change;
    else avgLoss += Math.abs(change);
  }
  avgGain /= period;
  avgLoss /= period;
  
  for (let i = period + 1; i < closes.length; i++) {
    const change = closes[i] - closes[i - 1];
    const gain = change > 0 ? change : 0;
    const loss = change < 0 ? Math.abs(change) : 0;
    
    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;
  }
  
  if (avgLoss === 0) return 100;
  const rs = avgGain / avgLoss;
  return 100 - (100 / (1 + rs));
}

// --- RSI SERIES (precomputed with Wilder smoothing) ---
function rsiSeries(closes: number[], period: number = 14): number[] {
  if (closes.length < period + 1) return [];
  
  const series: number[] = [];
  let avgGain = 0;
  let avgLoss = 0;
  
  for (let i = 1; i <= period; i++) {
    const change = closes[i] - closes[i - 1];
    if (change > 0) avgGain += change;
    else avgLoss += Math.abs(change);
  }
  avgGain /= period;
  avgLoss /= period;
  
  const firstRs = avgLoss === 0 ? 100 : 100 - (100 / (1 + avgGain / avgLoss));
  series.push(Math.round(firstRs * 10) / 10);
  
  for (let i = period + 1; i < closes.length; i++) {
    const change = closes[i] - closes[i - 1];
    const gain = change > 0 ? change : 0;
    const loss = change < 0 ? Math.abs(change) : 0;
    
    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;
    
    if (avgLoss === 0) {
      series.push(100);
    } else {
      const rs = avgGain / avgLoss;
      series.push(Math.round((100 - (100 / (1 + rs))) * 10) / 10);
    }
  }
  
  return series;
}

// --- STOCHRSI (TradingView exact) ---
function stochRsi(closes: number[], rsiPeriod: number = 14, stochPeriod: number = 14, kSmooth: number = 3, dSmooth: number = 3): { k: number; d: number } {
  const rsiValues = rsiSeries(closes, rsiPeriod);
  
  if (rsiValues.length < stochPeriod + kSmooth - 1) return { k: 50, d: 50 };
  
  const rawK: number[] = [];
  for (let i = stochPeriod - 1; i < rsiValues.length; i++) {
    const window = rsiValues.slice(i - stochPeriod + 1, i + 1);
    const lowest = Math.min(...window);
    const highest = Math.max(...window);
    if (highest === lowest) {
      rawK.push(50);
    } else {
      rawK.push(((rsiValues[i] - lowest) / (highest - lowest)) * 100);
    }
  }
  
  const kValues: number[] = [];
  for (let i = kSmooth - 1; i < rawK.length; i++) {
    kValues.push(avg(rawK.slice(i - kSmooth + 1, i + 1)));
  }
  
  if (kValues.length < dSmooth) return { k: 50, d: 50 };
  
  const currentK = kValues[kValues.length - 1];
  const currentD = avg(kValues.slice(-dSmooth));
  
  return { k: Math.round(currentK * 10) / 10, d: Math.round(currentD * 10) / 10 };
}

// --- WILDER SMOOTHING ---
function wilderSmooth(values: number[], period: number): number[] {
  const result: number[] = [avg(values.slice(0, period))];
  for (let i = period; i < values.length; i++) {
    result.push((result[result.length - 1] * (period - 1) + values[i]) / period);
  }
  return result;
}

// --- ADX (Wilder-smoothed, proper) ---
function adx(candles: Candle[], period: number = 14): number {
  if (candles.length < period + 1) return 0;
  
  const trs: number[] = [];
  const plusDMs: number[] = [];
  const minusDMs: number[] = [];
  
  for (let i = 1; i < candles.length; i++) {
    const c = candles[i];
    const p = candles[i - 1];
    trs.push(Math.max(c.high - c.low, Math.abs(c.high - p.close), Math.abs(c.low - p.close)));
    plusDMs.push(c.high - p.high > p.low - c.low ? Math.max(c.high - p.high, 0) : 0);
    minusDMs.push(p.low - c.low > c.high - p.high ? Math.max(p.low - c.low, 0) : 0);
  }
  
  const atrSmooth = wilderSmooth(trs, period);
  const plusDISmooth = wilderSmooth(plusDMs, period);
  const minusDISmooth = wilderSmooth(minusDMs, period);
  
  const dxValues: number[] = [];
  for (let i = 0; i < atrSmooth.length; i++) {
    const pDI = (plusDISmooth[i] / atrSmooth[i]) * 100;
    const mDI = (minusDISmooth[i] / atrSmooth[i]) * 100;
    const dx = (pDI + mDI === 0) ? 0 : (Math.abs(pDI - mDI) / (pDI + mDI)) * 100;
    dxValues.push(dx);
  }
  
  const adxSmooth = wilderSmooth(dxValues, period);
  return Math.round(adxSmooth[adxSmooth.length - 1] * 10) / 10;
}

// --- AGGREGATE 4H TO 1D ---
function aggregateTo1D(candles4h: Candle[]): Candle[] {
  const sorted = [...candles4h].sort((a, b) => a.timestamp - b.timestamp);
  const groups: Map<string, Candle[]> = new Map();
  
  for (const c of sorted) {
    const date = new Date(c.timestamp);
    const key = `${date.getUTCFullYear()}-${date.getUTCMonth()}-${date.getUTCDate()}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(c);
  }
  
  const daily: Candle[] = [];
  for (const [, bars] of groups) {
    if (bars.length === 0) continue;
    daily.push({
      timestamp: bars[0].timestamp,
      open: bars[0].open,
      high: Math.max(...bars.map(b => b.high)),
      low: Math.min(...bars.map(b => b.low)),
      close: bars[bars.length - 1].close,
      volume: bars.reduce((sum, b) => sum + b.volume, 0),
    });
  }
  
  return daily.sort((a, b) => a.timestamp - b.timestamp);
}

// --- FIND PIVOTS ---
function findPivots(candles: Candle[], direction: "LONG" | "SHORT"): { index: number; price: number; timestamp: number }[] {
  const pivots: { index: number; price: number; timestamp: number }[] = [];
  
  for (let i = 3; i < candles.length - 3; i++) {
    const c = candles[i];
    const isSwingLow = c.low < candles[i-1].low && c.low < candles[i-2].low && c.low < candles[i+1].low && c.low < candles[i+2].low;
    const isSwingHigh = c.high > candles[i-1].high && c.high > candles[i-2].high && c.high > candles[i+1].high && c.high > candles[i+2].high;
    
    if (direction === "LONG" && isSwingLow) {
      pivots.push({ index: i, price: c.low, timestamp: c.timestamp });
    }
    if (direction === "SHORT" && isSwingHigh) {
      pivots.push({ index: i, price: c.high, timestamp: c.timestamp });
    }
  }
  
  return pivots;
}

// --- STATEFUL TRENDLINE ---
function getTrendline(pair: string, candles: Candle[], direction: "LONG" | "SHORT", track: "FAST" | "MACRO"): { price: number; r2: number; age: number } | null {
  // Refit from the current rolling candle window. The previous cache stored
  // array-index slope/intercept values and reused them after the window shifted,
  // which changed the meaning of every cached x-coordinate.
  const len = candles.length;
  if (len < 20) return null;
  const pivots = findPivots(candles, direction);
  if (pivots.length < 3) return null;
  const recentPivots = pivots.slice(-5);
  const n = recentPivots.length;
  const sumX = recentPivots.reduce((s, p) => s + p.index, 0);
  const sumY = recentPivots.reduce((s, p) => s + p.price, 0);
  const sumXY = recentPivots.reduce((s, p) => s + p.index * p.price, 0);
  const sumX2 = recentPivots.reduce((s, p) => s + p.index * p.index, 0);
  const denominator = n * sumX2 - sumX * sumX;
  if (!Number.isFinite(denominator) || denominator === 0) return null;
  const slope = (n * sumXY - sumX * sumY) / denominator;
  const intercept = (sumY - slope * sumX) / n;
  const yMean = sumY / n;
  const ssTotal = recentPivots.reduce((s, p) => s + Math.pow(p.price - yMean, 2), 0);
  const ssResidual = recentPivots.reduce((s, p) => s + Math.pow(p.price - (slope * p.index + intercept), 2), 0);
  const r2 = ssTotal === 0 ? 0 : 1 - ssResidual / ssTotal;
  const now = candles[len - 1].timestamp;
  const price = slope * (len - 1) + intercept;
  trendlineStore.set(pair + ":" + track + ":" + direction, {
    slope, intercept, pivots: recentPivots, lastUpdated: now, direction
  });
  if (!Number.isFinite(price) || price <= 0) return null;
  return { price, r2: Math.round(r2 * 100) / 100, age: 0 };
}

// --- 1D TREND ---
// Daily EMA8/21 is the macro direction for ENTRY_2.
// DAILY MACRO: slower EMA8/21 direction used by ENTRY_2 and daily reversal exits.
export function trend1DMacro(candles1d: Candle[]): { direction: Direction | null; strength: string; ema8: number; ema21: number; price: number } {
  const closes = candles1d.map(c => c.close);
  if (closes.length < 25) return { direction: null, strength: "WEAK", ema8: 0, ema21: 0, price: closes.at(-1) ?? 0 };
  const e8 = ema(closes, 8), e21 = ema(closes, 21);
  const ema8 = e8.at(-1)!, ema21 = e21.at(-1)!, price = closes.at(-1)!;
  const direction: Direction | null = ema8 > ema21 ? "LONG" : ema8 < ema21 ? "SHORT" : null;
  const highs = candles1d.slice(-20).map(c => c.high), lows = candles1d.slice(-20).map(c => c.low);
  const hh = highs.at(-1)! > Math.max(...highs.slice(0, -1)), ll = lows.at(-1)! < Math.min(...lows.slice(0, -1));
  const strength = (direction === "LONG" && hh) || (direction === "SHORT" && ll) ? "STRONG" : "MEDIUM";
  return { direction, strength, ema8, ema21, price };
}

// DAILY FAST BIAS: EMA5/13 stack + price confirmation vs EMA5 + EMA5 slope.
export function trend1DFast(candles1d: Candle[]): { direction: Direction | null; strength: string; ema5: number; ema13: number; price: number; priceAboveEma5: boolean; slopeUp: boolean; slope: number } {
  const closes = candles1d.map(c => c.close);
  if (closes.length < 25) return { direction: null, strength: "WEAK", ema5: 0, ema13: 0, price: closes.at(-1) ?? 0, priceAboveEma5: false, slopeUp: false, slope: 0 };
  const e5 = ema(closes, 5), e13 = ema(closes, 13);
  const ema5 = e5.at(-1)!, ema13 = e13.at(-1)!, previousEma5 = e5.at(-2)!, price = closes.at(-1)!;
  const priceAboveEma5 = price > ema5, slope = ema5 - previousEma5, slopeUp = slope > 0;
  const direction: Direction | null =
    ema5 > ema13 && priceAboveEma5 && slopeUp ? "LONG" :
    ema5 < ema13 && price < ema5 && slope < 0 ? "SHORT" : null;
  const highs = candles1d.slice(-20).map(c => c.high), lows = candles1d.slice(-20).map(c => c.low);
  const hh = highs.at(-1)! > Math.max(...highs.slice(0, -1)), ll = lows.at(-1)! < Math.min(...lows.slice(0, -1));
  const strength = (direction === "LONG" && hh) || (direction === "SHORT" && ll) ? "STRONG" : direction ? "MEDIUM" : "WEAK";
  return { direction, strength, ema5, ema13, price, priceAboveEma5, slopeUp, slope };
}

function ema(closes: number[], period: number): number[] {
  const k = 2 / (period + 1);
  const ema: number[] = [closes[0]];
  for (let i = 1; i < closes.length; i++) {
    ema.push(closes[i] * k + ema[i - 1] * (1 - k));
  }
  return ema;
}

// --- ATR ---
function atr(candles: Candle[], period: number = 14): number {
  const start = Math.max(1, candles.length - period);
  const trs: number[] = [];
  for (let i = start; i < candles.length; i++) {
    const c = candles[i];
    const p = candles[i - 1];
    trs.push(Math.max(c.high - c.low, Math.abs(c.high - p.close), Math.abs(c.low - p.close)));
  }
  return avg(trs);
}

// --- MAIN SIGNAL ---
export function evaluateGates(pair:string,candles4h:Candle[],currentPrice:number,activeSignals:Array<{pair:string;direction:"LONG"|"SHORT";type?:string;tp1?:number;tp2?:number;target?:number}> =[]):any {
 const bars=[...candles4h],price=currentPrice??bars.at(-1)?.close??0;
 const daily=aggregateTo1D(bars),macro=trend1DMacro(daily),closes=bars.map(x=>x.close),st=stochRsi(closes);
 const direction=macro.direction;
 const trendline=direction?getTrendline(pair,bars,direction,"MACRO"):null;
 const distance=trendline&&trendline.price>0?(price-trendline.price)/trendline.price*100:null;
 const near=distance!==null&&Math.abs(distance)<1.2;
 const extreme=direction==="LONG"?st.k<20:direction==="SHORT"?st.k>80:false;
 const hardCap=direction==="LONG"?st.k<5:direction==="SHORT"?st.k>95:false;
 const exhausted=!!direction&&isExhaustionBlocked(pair,direction,st.k);
 const active=activeSignals.some(x=>x.pair===pair);
 const correlationCapBlocked=!!direction&&activeSignals.filter(x=>x.direction===direction).length>=2;
 const hysteresis=!!direction&&isHysteresisBlocked(pair,"ENTRY_1",price,bars.at(-1)?.timestamp??0);
 const ready=!!direction&&!!trendline&&near&&extreme&&!hardCap&&!exhausted&&!active&&!correlationCapBlocked&&!hysteresis;
 const regime=computeRegime(bars);
 const fourHCloses=closes,e5=ema(fourHCloses,5).at(-1)??0,e13=ema(fourHCloses,13).at(-1)??0;
 const fourHDirection=e5>e13?"LONG":e5<e13?"SHORT":null;
 const missing:string[]=[];
 if(!direction)missing.push("daily EMA8/21 direction unavailable");
 if(!trendline)missing.push("confirmed 4H trendline unavailable");
 if(!near)missing.push("price outside 1.2% trendline proximity");
 if(!extreme)missing.push("directional Stoch RSI extreme not met");
 if(hardCap)missing.push("Stoch RSI exhaustion hard cap");
 if(exhausted)missing.push("repeat ENTRY_1 blocked until Stoch RSI leaves extreme");
 if(active)missing.push("active position already exists for pair");
 if(correlationCapBlocked)missing.push("maximum two active positions in the same direction");
 if(hysteresis)missing.push("24h/0.5% ENTRY_1 hysteresis");
 return {
  direction:ready?direction:null,zone:null,trendlineSlope:0,
  trendline:trendline?{price:trendline.price,distancePct:distance===null?null:Math.abs(distance),r2:trendline.r2,reason:"Daily EMA8/21 direction + confirmed 4H trendline"}:null,
  trendlines:{macro:trendline?{price:trendline.price,distancePct:distance}:null},
  alignment:{daily:direction,entry1Daily:direction,fourH:fourHDirection,regime:regime.state,sizeMultiplier:regime.sizeMultiplier,momentumAligned:!!direction&&fourHDirection===direction,exhaustion:hardCap?"Stoch hard cap":exhausted?"Stoch extreme lock":null},
  momentumAligned:!!direction&&fourHDirection===direction,
  exhaustion:hardCap?"Stoch hard cap":exhausted?"Stoch extreme lock":null,
  filtersPass:!hardCap&&!exhausted,
  trigger:{entry1:ready,entry2:false,signalType:ready?"ENTRY_1":null,nearTrendline:near,stochExtreme:extreme,stochTurning:false,beyondTrendline:false,confirming:false,emaAligned:false,entry1Reason:ready?"Daily EMA8/21 + directional 4H Stoch extreme + trendline proximity":"not_ready",entry2Reason:"ENTRY_2 disabled"},
  stopCalc:null,missing,allPassed:ready
 };
}


export function generateSignal(pair:string,candles1h:Candle[],candles4h:Candle[],candles15m:Candle[],currentPrice?:number,nowOverride?:number,_lastBreakout?:any,_entry1State?:any,_entry2AlreadyFired=false,_activeSignals:Array<{pair:string;direction:"LONG"|"SHORT";type?:string;tp1?:number;tp2?:number;target?:number}> =[]):SignalResult {
 const debug:string[]=[],bars=[...candles4h],now=nowOverride??Date.now();
 if(bars.length<30){debug.push("[WAIT] Insufficient 4H candle data");return{market:getMarketSnapshot(pair,candles1h,candles4h,candles15m),debug};}
 const daily=aggregateTo1D(bars),macro=trend1DMacro(daily),direction=macro.direction;
 const regime=computeRegime(bars),price=currentPrice??bars.at(-1)!.close,closes=bars.map(x=>x.close);
 const st=stochRsi(closes),rv=rsi(closes),av=adx(bars),candleTimestamp=bars.at(-1)!.timestamp;
 const trendline=direction?getTrendline(pair,bars,direction,"MACRO"):null;
 const distance=trendline&&trendline.price>0?(price-trendline.price)/trendline.price*100:null;
 const near=distance!==null&&Math.abs(distance)<1.2;
 const extreme=direction==="LONG"?st.k<20:direction==="SHORT"?st.k>80:false;
 const hardCap=direction==="LONG"?st.k<5:direction==="SHORT"?st.k>95:false;
 const exhausted=!!direction&&isExhaustionBlocked(pair,direction,st.k);
 const activePairPosition=_activeSignals.some(x=>x.pair===pair);
 const correlationCapBlocked=!!direction&&_activeSignals.filter(x=>x.direction===direction).length>=2;
 const hysteresis=!!direction&&isHysteresisBlocked(pair,"ENTRY_1",price,candleTimestamp);
 const fourH5=ema(closes,5).at(-1)??0,fourH13=ema(closes,13).at(-1)??0;
 const fourHDirection:Direction|null=fourH5>fourH13?"LONG":fourH5<fourH13?"SHORT":null;
 const momentumAligned=!!direction&&fourHDirection===direction;
 debug.push("[DAILY] MACRO EMA8/21="+(direction??"NONE")+" | 4H EMA5/13 management="+(fourHDirection??"NEUTRAL"));
 debug.push("[V28 ENTRY_1] "+pair+" | direction="+(direction??"NONE")+" | trendlineDistance="+(distance===null?"N/A":distance.toFixed(2)+"%")+" | StochK="+st.k+" | extreme="+extreme);
 if(!direction)debug.push("[WAIT] Daily EMA8/21 direction unavailable");
 if(!trendline)debug.push("[WAIT] Confirmed 4H trendline unavailable");
 if(!near)debug.push("[WAIT] Price outside 1.2% 4H trendline proximity");
 if(!extreme)debug.push("[WAIT] Directional Stoch RSI extreme not met");
 if(hardCap)debug.push("[WAIT] Stoch RSI hard exhaustion cap");
 if(exhausted)debug.push("[EXHAUSTION] Repeat ENTRY_1 blocked until Stoch RSI leaves the extreme zone");
 if(activePairPosition)debug.push("[SUPPRESSED] active_position_exists");
 if(correlationCapBlocked)debug.push("[WAIT] Correlation cap reached: already 2 active "+direction+" positions.");
 if(hysteresis)debug.push("[HYSTERESIS] ENTRY_1 blocked inside 24h/0.5% band");
 if(!direction||!trendline||!near||!extreme||hardCap||exhausted||activePairPosition||correlationCapBlocked||hysteresis)
  return{market:getMarketSnapshot(pair,candles1h,candles4h,candles15m),debug};
 const avalue=atr(bars,14),recent=bars.slice(-20);
 if(!Number.isFinite(avalue)||avalue<=0){debug.push("[SIGNAL BLOCKED] invalid ATR");return{market:getMarketSnapshot(pair,candles1h,candles4h,candles15m),debug};}
 const low=Math.min(...recent.map(x=>x.low)),high=Math.max(...recent.map(x=>x.high));
 let stop=direction==="LONG"?Math.min(low,price-2*avalue):Math.max(high,price+2*avalue);
 const target=direction==="LONG"?price+TP2_ATR_MULTIPLIER*avalue:price-TP2_ATR_MULTIPLIER*avalue;
 const originalRisk=direction==="LONG"?price-stop:stop-price;
 const originalReward=direction==="LONG"?target-price:price-target;
 const originalRr=originalRisk>0?originalReward/originalRisk:NaN;
 if(!Number.isFinite(originalRr)||originalRr<MIN_RR){debug.push("[SIGNAL BLOCKED] R:R "+(Number.isFinite(originalRr)?originalRr.toFixed(2):"invalid")+" < "+MIN_RR);return{market:getMarketSnapshot(pair,candles1h,candles4h,candles15m),debug};}
 const liquidationPrice=direction==="LONG"?price*(1-1/MAX_LEVERAGE+MAINTENANCE_MARGIN_RATE):price*(1+1/MAX_LEVERAGE-MAINTENANCE_MARGIN_RATE);
 if(direction==="LONG"&&stop<liquidationPrice)stop=liquidationPrice;
 else if(direction==="SHORT"&&stop>liquidationPrice)stop=liquidationPrice;
 const actualRisk=direction==="LONG"?price-stop:stop-price,actualReward=direction==="LONG"?target-price:price-target;
 const actualRr=actualRisk>0?actualReward/actualRisk:NaN;
 if(!Number.isFinite(actualRr)||actualRisk<=0||actualReward<=0){debug.push("[SIGNAL BLOCKED] Invalid protected trade risk/reward");return{market:getMarketSnapshot(pair,candles1h,candles4h,candles15m),debug};}
 const size=regime.sizeMultiplier===1?0.5:0.25;
 const tp1=direction==="LONG"?price*1.03:price*0.97;
 const signal:Signal={
  id:pair+"_ENTRY_1_"+now,pair,direction,type:"ENTRY_1",signalClass:"TREND",sizeMultiplier:size,
  entry:price,stop,tp1,tp2:target,rr:Math.round(actualRr*100)/100,
  adx:Math.round(av*10)/10,rsi:Math.round(rv*10)/10,stochK:st.k,stochD:st.d,
  expectedMove:Math.round(Math.abs(target-price)/price*1000)/10,
  reason:direction+" ENTRY_1 | Daily EMA8/21 macro direction + 4H Stoch RSI extreme + confirmed 4H trendline proximity",
  timestamp:now,version:CURRENT_SIGNAL_VERSION,
  context:{regime:regime.state,trendlinePrice:trendline.price,momentumAligned,fourHDirection,dailyDirection:direction,entry1Direction:direction,closed4hTimestamp:candleTimestamp}
 };
 debug.push("[TRIGGER] ENTRY_1 "+direction);
 debug.push("[STOP] "+priceRound(signal.stop)+" | V28 swing/ATR stop");
 debug.push("[TARGET] TP2 "+priceRound(signal.tp2)+" | 4x ATR; TP1 remains existing 3% partial-management level");
 debug.push("[SIGNAL] "+signal.direction+" ENTRY_1 entry="+priceRound(signal.entry)+" SL="+priceRound(signal.stop)+" TP="+priceRound(signal.tp2)+" RR="+signal.rr);
 return{signal,market:getMarketSnapshot(pair,candles1h,candles4h,candles15m),debug};
}


// --- MARKET SNAPSHOT ---
export function getMarketSnapshot(pair:string,_candles1h:Candle[],candles4h:Candle[],_candles15m:Candle[]):any{
 const bars=[...candles4h],dailyCandles=aggregateTo1D(bars),macro=trend1DMacro(dailyCandles),fast=trend1DFast(dailyCandles),reg=computeRegime(bars),q=bars.map(x=>x.close),dq=dailyCandles.map(x=>x.close);
 const st=stochRsi(q),st1=stochRsi(dq),e5=ema(q,5).at(-1)??0,e13=ema(q,13).at(-1)??0,e8=ema(q,8).at(-1)??0,e21=ema(q,21).at(-1)??0;
 const d5=ema(dq,5).at(-1)??0,d8=ema(dq,8).at(-1)??0,d13=ema(dq,13).at(-1)??0,d21=ema(dq,21).at(-1)??0;
 const direction=macro.direction??null,entry1Direction=macro.direction??null,fourHDirection=e5>e13?"LONG":e5<e13?"SHORT":null;
 const momentumAligned=direction?fourHDirection===direction:null,rv=rsi(q),av=adx(bars);
 const hardCap=direction==="LONG"?st.k<5:direction==="SHORT"?st.k>95:false;
 const tl=macro.direction?getTrendline(pair,bars,macro.direction,"MACRO"):fast.direction?getTrendline(pair,bars,fast.direction,"FAST"):null,price=bars.at(-1)?.close??0,trendlineDistancePct=tl&&tl.price>0?Math.abs(price-tl.price)/tl.price*100:null;
 return{pair,price,timestamp:Date.now(),trend:reg.state,regime:reg.state,dailyDirection:macro.direction??null,entry1Direction:macro.direction??null,alignedDirection:macro.direction??null,dailyStrength:macro.strength,dailyClose:dq.at(-1)??0,dailyFastEma5:fast.ema5,dailyFastEma13:fast.ema13,dailyFastPrice:fast.price,dailyFastPriceAboveEma5:fast.priceAboveEma5,dailyFastEma5Slope:fast.slope,dailyFastEma5SlopeUp:fast.slopeUp,dailyE5:d5,dailyE8:d8,dailyE13:d13,dailyE21:d21,ema5_1d:d5,ema8_1d:d8,ema13_1d:d13,ema21_1d:d21,ema5_4h:e5,ema13_4h:e13,ema8_4h:e8,ema21_4h:e21,fourHTacticalDirection:fourHDirection??"NEUTRAL",fourHDirection:fourHDirection??"NEUTRAL",trendlineDistancePct,stochK:st.k,stochD:st.d,stochK4h:st.k,stochD4h:st.d,stochK1d:st1.k,stochD1d:st1.d,adx:av,rsi:rv,trendlinePrice:tl?.price??0,distToTrendline:trendlineDistancePct,sizeMultiplier:reg.sizeMultiplier,momentumAligned,exhaustion:hardCap?"Stoch hard cap":null,strategyStatus:"V28 ENTRY_1 ONLY — DAILY MACRO EMA8/21 "+(direction??"UNAVAILABLE")+" | 4H EMA5/13 MANAGEMENT ONLY"};
}

// --- VALIDITY ---
export interface ValidityCheck{valid:boolean;reason:string;exited:boolean}
export function isSignalStillValid(signal:Signal,p:number,now:number=Date.now()):ValidityCheck{
 const ttl=24*60*60*1000;
 if(now-signal.timestamp>ttl)return{valid:false,reason:"expired_ttl",exited:true};
 // V28 alerts are MARKET entries by default. Only explicitly pending LIMIT orders can be missed.
 if(signal.orderType==="LIMIT"){
  const entryBuffer=1.02;
  if((signal.direction==="LONG"&&p>signal.entry*entryBuffer)||(signal.direction==="SHORT"&&p<signal.entry*(2-entryBuffer)))return{valid:false,reason:"missed_entry",exited:true};
 }
 if((signal.direction==="LONG"&&p<=signal.stop)||(signal.direction==="SHORT"&&p>=signal.stop))return{valid:false,reason:"sl_hit",exited:true};
 const tp=signal.tp2??signal.tp1;if((signal.direction==="LONG"&&p>=tp)||(signal.direction==="SHORT"&&p<=tp))return{valid:false,reason:"tp_hit",exited:true};
 return{valid:true,reason:"active",exited:false};
}
export function filterExpiredSignals(signals:Signal[],prices:Record<string,number>,now?:number){const active:Signal[]=[],exited:{signal:Signal;reason:string}[]=[];for(const s of signals){const p=prices[s.pair];if(p===undefined){active.push(s);continue}const v=isSignalStillValid(s,p,now);if(v.valid)active.push(s);else exited.push({signal:s,reason:v.reason});}return{active,exited};}
export type TradeStatus="ACTIVE"|"TP_HIT"|"SL_HIT"|"EXPIRED";
export function checkTradeStatus(s:Signal,p:number,now=Date.now()):TradeStatus{const v=isSignalStillValid(s,p,now);if(v.reason==="expired_ttl")return"EXPIRED";if(v.reason==="sl_hit")return"SL_HIT";if(v.reason==="tp_hit")return"TP_HIT";return"ACTIVE";}
export interface HoldResult{shouldHold:boolean;reason:string;managementState:"STAY"|"EXIT";recommendation:"STAY IN TRADE"|"EXIT TRADE";newStop?:number;exitPrice?:number;fourHDirection:Direction|null;momentumAligned:boolean|null;profitable:boolean|null}
export function shouldHold(s:Signal,c:Candle[],p:number,now=Date.now(),_lastExitAlertAt?:number):HoldResult{
  // Fresh positions get two complete 4H candles to develop before the
  // losing-trade EMA5/13 momentum exit is enforced. Price-based SL/TP checks
  // below remain active throughout this grace period.
  const ageInHours=(now-s.timestamp)/(1000*60*60);
  const inGracePeriod=ageInHours>=0&&ageInHours<8;
  const bars=[...c], fallbackDirection=s.context?.fourHDirection??null;
  const fallbackAligned=typeof s.context?.momentumAligned==="boolean"?s.context.momentumAligned:null;
  if(bars.length<22)return{shouldHold:true,reason:"insufficient_4h_history",managementState:"STAY",recommendation:"STAY IN TRADE",fourHDirection:fallbackDirection,momentumAligned:fallbackAligned,profitable:null};
  const closes=bars.map(x=>x.close),e5=ema(closes,5).at(-1)??0,e13=ema(closes,13).at(-1)??0;
  const fourHDirection:Direction|null=e5>e13?"LONG":e5<e13?"SHORT":null;
  const momentumAligned=fourHDirection===null?null:fourHDirection===s.direction;
  const profitable=s.direction==="LONG"?p>s.entry:p<s.entry, state={fourHDirection,momentumAligned,profitable};
  const v=isSignalStillValid(s,p,now);
  if(!v.valid)return{shouldHold:false,reason:v.reason,managementState:"EXIT",recommendation:"EXIT TRADE",...state,exitPrice:p};

  // Daily reversal is determined only by the slower EMA8/21 macro trend.
  const dailyTrend=trend1DMacro(aggregateTo1D(bars));
  const dailyReversed=(s.direction==="LONG"&&dailyTrend.direction==="SHORT")||(s.direction==="SHORT"&&dailyTrend.direction==="LONG");

  // Do not let 4H EMA5/13 misalignment close a fresh, unprofitable position
  // during its first eight hours. Stop loss and take profit remain authoritative.
  if(momentumAligned===false&&!profitable&&!inGracePeriod)
    return{shouldHold:false,reason:"4h_ema5_13_misaligned_unprofitable_exit",managementState:"EXIT",recommendation:"EXIT TRADE",...state,exitPrice:p};
  if(momentumAligned===false&&profitable)
    return{shouldHold:true,reason:"4h_ema5_13_misaligned_profitable_hold",managementState:"STAY",recommendation:"STAY IN TRADE",...state};

  if(dailyReversed&&!profitable)
    return{shouldHold:false,reason:"daily_ema8_21_reversed_unprofitable",managementState:"EXIT",recommendation:"EXIT TRADE",...state,exitPrice:p};

  const st=stochRsi(closes),opposite=s.direction==="LONG"?st.k>80:st.k<20;
  // Oversold Stoch during a SHORT downtrend (or overbought Stoch during a LONG
  // uptrend) is trend confirmation. Suppress this exit whenever both the Daily
  // EMA8/21 macro and 4H EMA5/13 momentum still agree with the position.
  // ADX is intentionally not part of this override: direction alignment alone
  // is the requested confirmation, including during fast impulsive moves.
  const strongTrendAligned=dailyTrend.direction===s.direction&&momentumAligned===true;
  if(opposite&&!strongTrendAligned)
    return{shouldHold:false,reason:"stoch_extreme_opposite_exit",managementState:"EXIT",recommendation:"EXIT TRADE",...state,exitPrice:p};
  if(opposite&&strongTrendAligned)
    return{shouldHold:true,reason:"stoch_extreme_held_strong_trend",managementState:"STAY",recommendation:"STAY IN TRADE",...state};
  return{shouldHold:true,reason:"4h_momentum_and_daily_macro_valid",managementState:"STAY",recommendation:"STAY IN TRADE",...state};
}

