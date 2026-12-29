// lib/strategy.ts — V29 Minimal Daily EMA8/21 + Closed 4H Stoch RSI
// Entries fill at the next 4H open; management uses fixed 2x ATR stop / 5x ATR target only.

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
 reason:string; timestamp:number; version:number; entryCandleTimestamp?:number; entry1Trigger?:"PIVOT_REJECTION"|"MACD_EXHAUSTION"|"BOTH"; pivotLevel?:number; macdHistogram?:number; previousMacdHistogram?:number; context?:{regime?:RegimeState;trendlinePrice?:number;momentumAligned?:boolean|null;fourHDirection?:Direction|null;dailyDirection?:Direction|null;entry1Direction?:Direction|null;closed4hTimestamp?:number;entry1Trigger?:"PIVOT_REJECTION"|"MACD_EXHAUSTION"|"BOTH";pivotLevel?:number;macdHistogram?:number;previousMacdHistogram?:number;dailyPivotTimestamp?:number};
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

export const CURRENT_SIGNAL_VERSION = 29;
const MIN_RR = 1.5;
const TARGET_ATR_MULTIPLIER = 5;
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

// ENTRY_1 reversal confirmation: use closed-candle Stoch RSI %K slope, not a %K/%D crossover.
export function isStochSlopeAligned(direction:"LONG"|"SHORT",currentK:number,previousK:number):boolean {
  return direction==="LONG"?currentK>previousK:currentK<previousK;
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
  const groups = new Map<string, Candle[]>();
  for (const c of sorted) {
    const date = new Date(c.timestamp);
    const key = `${date.getUTCFullYear()}-${date.getUTCMonth()}-${date.getUTCDate()}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(c);
  }
  // Match the research replay: only completed UTC days containing all six
  // 4H candles contribute to the daily EMA8/21 direction.
  return [...groups.values()]
    .filter(bars => bars.length === 6)
    .map(bars => ({
      timestamp: bars[0].timestamp,
      open: bars[0].open,
      high: Math.max(...bars.map(b => b.high)),
      low: Math.min(...bars.map(b => b.low)),
      close: bars[bars.length - 1].close,
      volume: bars.reduce((sum, b) => sum + b.volume, 0),
    }))
    .sort((a, b) => a.timestamp - b.timestamp);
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


// --- ENTRY_1 STRUCTURAL EXHAUSTION (PIVOT OR MACD) ---
export interface DailyPivotLevels {
  P: number;
  R1: number;
  R2: number;
  S1: number;
  S2: number;
}

export type Entry1StructuralTrigger = "PIVOT_REJECTION" | "MACD_EXHAUSTION" | "BOTH";

export interface Entry1StructuralState {
  pivots: DailyPivotLevels | null;
  shortPivotLevel: number | null;
  longPivotLevel: number | null;
  macdHistogram: number | null;
  previousMacdHistogram: number | null;
  shortMacdExhaustion: boolean;
  longMacdExhaustion: boolean;
  shortReady: boolean;
  longReady: boolean;
  shortTrigger: Entry1StructuralTrigger | null;
  longTrigger: Entry1StructuralTrigger | null;
}

export const PIVOT_PROXIMITY_PCT = 0.0025;
export const PIVOT_REJECTION_WICK_RATIO = 0.35;

// Classic floor pivots from the last fully completed UTC daily candle.
export function calculateDailyPivots(previousCompletedDailyCandle: Candle): DailyPivotLevels {
  const { high, low, close } = previousCompletedDailyCandle;
  const range = high - low;
  const P = (high + low + close) / 3;
  return {
    P,
    R1: 2 * P - low,
    R2: P + range,
    S1: 2 * P - high,
    S2: P - range,
  };
}

export function findShortPivotRejectionLevel(candle: Candle, pivots: DailyPivotLevels): number | null {
  const range = candle.high - candle.low;
  if (range <= 0) return null;
  const upperWick = candle.high - Math.max(candle.open, candle.close);
  const rejectionCandle = candle.close < candle.open || upperWick / range >= PIVOT_REJECTION_WICK_RATIO;
  if (!rejectionCandle) return null;

  for (const level of [pivots.P, pivots.R1, pivots.R2]) {
    const wickTouchedLevel =
      Math.abs(candle.high - level) / level <= PIVOT_PROXIMITY_PCT;
    if (wickTouchedLevel && candle.close < level) return level;
  }
  return null;
}

export function findLongPivotRejectionLevel(candle: Candle, pivots: DailyPivotLevels): number | null {
  const range = candle.high - candle.low;
  if (range <= 0) return null;
  const lowerWick = Math.min(candle.open, candle.close) - candle.low;
  const rejectionCandle = candle.close > candle.open || lowerWick / range >= PIVOT_REJECTION_WICK_RATIO;
  if (!rejectionCandle) return null;

  for (const level of [pivots.P, pivots.S1, pivots.S2]) {
    const wickTouchedLevel =
      Math.abs(candle.low - level) / level <= PIVOT_PROXIMITY_PCT;
    if (wickTouchedLevel && candle.close > level) return level;
  }
  return null;
}

// TradingView-style MACD(12, 26, 9) histogram over closed 4H closes.
export function calculateMacdHistogram(closes: number[]): { current: number; previous: number } | null {
  if (closes.length < 35 || closes.some(value => !Number.isFinite(value))) return null;
  const fast = ema(closes, 12);
  const slow = ema(closes, 26);
  const macdLine = fast.map((value, index) => value - slow[index]);
  const signalLine = ema(macdLine, 9);
  const histogram = macdLine.map((value, index) => value - signalLine[index]);
  if (histogram.length < 2) return null;
  const current = histogram.at(-1)!;
  const previous = histogram.at(-2)!;
  return Number.isFinite(current) && Number.isFinite(previous) ? { current, previous } : null;
}

// SHORT: positive bars contract toward zero, or the histogram crosses below zero.
export function hasShortMacdExhaustion(current: number, previous: number): boolean {
  return (previous > 0 && current > 0 && current < previous) ||
    (previous >= 0 && current < 0);
}

// LONG: negative bars contract toward zero, or the histogram crosses above zero.
export function hasLongMacdExhaustion(current: number, previous: number): boolean {
  return (previous < 0 && current < 0 && current > previous) ||
    (previous <= 0 && current > 0);
}

function findRecentPivotRejectionLevel(
  candles4h: Candle[],
  pivots: DailyPivotLevels,
  direction: "LONG" | "SHORT",
): number | null {
  const startIndex = Math.max(0, candles4h.length - 3);

  // Search newest to oldest so the most recent valid rejection wins.
  for (let i = candles4h.length - 1; i >= startIndex; i--) {
    const candle = candles4h[i];
    const rejectedLevel = direction === "SHORT"
      ? findShortPivotRejectionLevel(candle, pivots)
      : findLongPivotRejectionLevel(candle, pivots);

    if (rejectedLevel === null) continue;

    // A later close through the rejected level invalidates this rejection.
    const invalidated = candles4h.slice(i + 1).some(laterCandle =>
      direction === "SHORT"
        ? laterCandle.close > rejectedLevel
        : laterCandle.close < rejectedLevel
    );

    if (!invalidated) return rejectedLevel;
  }

  return null;
}

export function evaluateRecentPivotRejection(
  candles4h: Candle[],
  pivots: DailyPivotLevels,
  direction: "LONG" | "SHORT",
): boolean {
  return findRecentPivotRejectionLevel(candles4h, pivots, direction) !== null;
}

// Evaluate the MACD histogram at each of the last three closed-candle
// endpoints. Each prefix uses the same full history available at that time.
export function evaluateRecentMacdExhaustion(
  candles4h: Candle[],
): { short: boolean; long: boolean } {
  const result = { short: false, long: false };
  const startIndex = Math.max(0, candles4h.length - 3);

  for (let i = startIndex; i < candles4h.length; i++) {
    const closes = candles4h.slice(0, i + 1).map(candle => candle.close);
    const histogram = calculateMacdHistogram(closes);
    if (!histogram) continue;

    if (hasShortMacdExhaustion(histogram.current, histogram.previous)) {
      result.short = true;
    }
    if (hasLongMacdExhaustion(histogram.current, histogram.previous)) {
      result.long = true;
    }
    if (result.short && result.long) break;
  }

  return result;
}

export function evaluateEntry1StructuralState(
  candles4h: Candle[],
  completedDailyCandles: Candle[],
): Entry1StructuralState {
  const previousCompletedDay = completedDailyCandles.at(-1);
  const pivots = previousCompletedDay
    ? calculateDailyPivots(previousCompletedDay)
    : null;

  const shortPivotLevel = pivots
    ? findRecentPivotRejectionLevel(candles4h, pivots, "SHORT")
    : null;
  const longPivotLevel = pivots
    ? findRecentPivotRejectionLevel(candles4h, pivots, "LONG")
    : null;

  const macdMemory = evaluateRecentMacdExhaustion(candles4h);
  const histogram = calculateMacdHistogram(candles4h.map(bar => bar.close));

  const shortMacdExhaustion = macdMemory.short;
  const longMacdExhaustion = macdMemory.long;
  const shortReady = shortPivotLevel !== null || shortMacdExhaustion;
  const longReady = longPivotLevel !== null || longMacdExhaustion;

  const shortTrigger: Entry1StructuralTrigger | null =
    shortPivotLevel !== null && shortMacdExhaustion ? "BOTH" :
    shortPivotLevel !== null ? "PIVOT_REJECTION" :
    shortMacdExhaustion ? "MACD_EXHAUSTION" : null;

  const longTrigger: Entry1StructuralTrigger | null =
    longPivotLevel !== null && longMacdExhaustion ? "BOTH" :
    longPivotLevel !== null ? "PIVOT_REJECTION" :
    longMacdExhaustion ? "MACD_EXHAUSTION" : null;

  return {
    pivots,
    shortPivotLevel,
    longPivotLevel,
    macdHistogram: histogram?.current ?? null,
    previousMacdHistogram: histogram?.previous ?? null,
    shortMacdExhaustion,
    longMacdExhaustion,
    shortReady,
    longReady,
    shortTrigger,
    longTrigger,
  };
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
 const direction=macro.direction,extreme=direction==="LONG"?st.k<20:direction==="SHORT"?st.k>80:false;
 const previousSt=closes.length>1?stochRsi(closes.slice(0,-1)):null;
 const stochTurning=!!direction&&!!previousSt&&isStochSlopeAligned(direction,st.k,previousSt.k);
 const structural=evaluateEntry1StructuralState(bars,daily);
 const structuralReady=direction==="SHORT"?structural.shortReady:direction==="LONG"?structural.longReady:false;
 const structuralTrigger=direction==="SHORT"?structural.shortTrigger:direction==="LONG"?structural.longTrigger:null;
 const active=activeSignals.some(x=>x.pair===pair);
 const ready=!!direction&&extreme&&stochTurning&&structuralReady&&!active&&bars.length>=30;
 const missing:string[]=[];
 if(!direction)missing.push("completed daily EMA8/21 direction unavailable");
 if(!extreme)missing.push("4H Stoch RSI not at directional extreme");
 if(direction&&!stochTurning)missing.push("4H Stoch RSI %K slope has not turned in the trade direction");
 if(direction&&!structuralReady)missing.push("neither daily pivot rejection nor MACD exhaustion is present");
 if(active)missing.push("active position already exists for pair");
 return {
  direction:ready?direction:null,
  trendline:null,trendlines:{macro:null},
  alignment:{daily:direction,entry1Daily:direction,fourH:null,regime:"NOT_USED",sizeMultiplier:1,momentumAligned:null,exhaustion:null},
  momentumAligned:null,exhaustion:null,filtersPass:true,
  trigger:{entry1:ready,entry2:false,signalType:ready?"ENTRY_1":null,nearTrendline:null,stochExtreme:extreme,stochTurning,pivotRejection:direction==="SHORT"?structural.shortPivotLevel!==null:structural.longPivotLevel!==null,macdExhaustion:direction==="SHORT"?structural.shortMacdExhaustion:structural.longMacdExhaustion,structuralTrigger, dailyPivots:structural.pivots, beyondTrendline:false,confirming:false,emaAligned:null,entry1Reason:ready?"V29 base + %K slope + "+structuralTrigger:"not_ready",entry2Reason:"disabled"},
  stopCalc:null,missing,allPassed:ready,price
 };
}

export function generateSignal(pair:string,candles1h:Candle[],candles4h:Candle[],candles15m:Candle[],currentPrice?:number,nowOverride?:number,_lastBreakout?:any,_entry1State?:any,_entry2AlreadyFired=false,_activeSignals:Array<{pair:string;direction:"LONG"|"SHORT";type?:string;tp1?:number;tp2?:number;target?:number}> =[]):SignalResult {
 const debug:string[]=[],bars=[...candles4h],now=nowOverride??Date.now();
 if(bars.length<30){debug.push("[WAIT] Insufficient 4H candle data");return{market:getMarketSnapshot(pair,candles1h,candles4h,candles15m),debug};}
 const daily=aggregateTo1D(bars),macro=trend1DMacro(daily),direction=macro.direction;
 const price=currentPrice??bars.at(-1)!.close,closes=bars.map(x=>x.close),st=stochRsi(closes),rv=rsi(closes),av=adx(bars);
 const candleTimestamp=bars.at(-1)!.timestamp;
 const extreme=direction==="LONG"?st.k<20:direction==="SHORT"?st.k>80:false;
 const previousSt=closes.length>1?stochRsi(closes.slice(0,-1)):null;
 // Only the current closed candle's %K slope flip can trigger ENTRY_1.
 const stochTurning=!!direction&&!!previousSt&&isStochSlopeAligned(direction,st.k,previousSt.k);
 const structural=evaluateEntry1StructuralState(bars,daily);
 const structuralReady=direction==="SHORT"?structural.shortReady:direction==="LONG"?structural.longReady:false;
 const structuralTrigger=direction==="SHORT"?structural.shortTrigger:direction==="LONG"?structural.longTrigger:null;
 const pivotLevel=direction==="SHORT"?structural.shortPivotLevel:direction==="LONG"?structural.longPivotLevel:null;
 const macdExhaustion=direction==="SHORT"?structural.shortMacdExhaustion:direction==="LONG"?structural.longMacdExhaustion:false;
 const activePairPosition=_activeSignals.some(x=>x.pair===pair);
 const trendline=direction?getDisplayTrendline(bars,direction):null;
 const trendlineDistancePct=trendline?Math.abs(price-trendline.price)/trendline.price*100:null;
 const nearTrendline=trendlineDistancePct!==null&&trendlineDistancePct<1.2;
 const beyondTrendline=!!trendline&&(direction==="LONG"?price>trendline.price*1.008:price<trendline.price*0.992);
 const last=bars.at(-1)!,previous=bars.at(-2)!;
 const confirming=direction==="LONG"?last.close>last.open&&last.close>previous.close:last.close<last.open&&last.close<previous.close;
 const closes4h=bars.map(x=>x.close),ema8_4h=ema(closes4h,8).at(-1)??0,ema21_4h=ema(closes4h,21).at(-1)??0;
 const emaAligned=direction==="LONG"?price>ema8_4h&&price>ema21_4h:direction==="SHORT"?price<ema8_4h&&price<ema21_4h:false;
 const volUp=last.volume>avg(bars.slice(-10).map(x=>x.volume))*1.3;
 const adxStrong=av>20;
 const stochMomentum=direction==="LONG"?st.k> (previousSt?.k??st.k):direction==="SHORT"?st.k<(previousSt?.k??st.k):false;
 const entry2Ready=nearTrendline&&!!direction&&stochTurning&&!extreme;
 const addReady=beyondTrendline&&confirming&&emaAligned&&(volUp||stochMomentum||adxStrong);
 const activity:string[]=[];
 if(entry2Ready)activity.push("ENTRY_2 "+direction+" — trendline retest with Stoch RSI turning; activity only, no alert");
 if(addReady)activity.push("ADD "+direction+" — trendline breakout confirmed; activity only, no alert");
 debug.push("[MINIMAL STRATEGY] "+pair+" | completed daily EMA8/21="+(direction??"NONE")+" | closed 4H Stoch K="+st.k+" previousK="+(previousSt?.k??"N/A")+" | directionalExtreme="+extreme+" | slopeAligned="+stochTurning+" | trendlineDistance="+(trendlineDistancePct===null?"N/A":trendlineDistancePct.toFixed(2)+"%"));
 debug.push("[STRUCTURE] 3-candle pivotRejection="+(pivotLevel!==null)+" | 3-candle macdExhaustion="+macdExhaustion+" | trigger="+(structuralTrigger??"NONE")+" | MACD histogram="+(structural.macdHistogram??"N/A")+" previous="+(structural.previousMacdHistogram??"N/A"));
 if(!direction)debug.push("[WAIT] Need 25 completed UTC daily candles and a daily EMA8/21 direction");
 if(!extreme)debug.push("[WAIT] 4H Stoch RSI has not reached the directional extreme (LONG <20 / SHORT >80)");
 if(direction&&!stochTurning)debug.push("[WAIT] 4H Stoch RSI %K has not turned in the trade direction on the latest closed candle");
 if(direction&&!structuralReady)debug.push("[WAIT] No valid pivot rejection or MACD exhaustion in the last 3 closed 4H candles");
 if(activePairPosition)debug.push("[SUPPRESSED] active_position_exists");
 if(!trendline)debug.push("[CONTEXT] No valid 4H swing trendline available");
 else debug.push("[CONTEXT] 4H trendline distance="+(trendlineDistancePct===null?"N/A":trendlineDistancePct.toFixed(2)+"%")+" — observational only, not an ENTRY_1 gate");
 if(!direction||!extreme||!stochTurning||!structuralReady||activePairPosition){
   const market=getMarketSnapshot(pair,candles1h,candles4h,candles15m);
   market.trendlinePrice=trendline?.price??market.trendlinePrice??null;
   market.trendlineDistancePct=trendlineDistancePct;
   market.strategyActivity=activity;
   if(entry2Ready)debug.push("[ACTIVITY] "+activity[0]);
   if(addReady)debug.push("[ACTIVITY] "+activity[activity.length-1]);
   return{market,debug};
 }
 const volatility=atr(bars,14);
 if(!Number.isFinite(volatility)||volatility<=0){debug.push("[SIGNAL BLOCKED] invalid 4H ATR(14)");return{market:getMarketSnapshot(pair,candles1h,candles4h,candles15m),debug};}
 const stop=direction==="LONG"?price-2*volatility:price+2*volatility;
 const target=direction==="LONG"?price+TARGET_ATR_MULTIPLIER*volatility:price-TARGET_ATR_MULTIPLIER*volatility;
 const signal:Signal={
  id:pair+"_MINIMAL_"+direction+"_"+candleTimestamp,pair,direction,type:"ENTRY_1",signalClass:"TREND",sizeMultiplier:1,
  entry:price,stop,tp1:target,tp2:target,rr:2.5,
  adx:Math.round(av*10)/10,rsi:Math.round(rv*10)/10,stochK:st.k,stochD:st.d,
  expectedMove:Math.round(Math.abs(target-price)/price*1000)/10,
  reason:direction+" | completed daily EMA8/21 + closed 4H Stoch RSI extreme + %K slope confirmation + "+structuralTrigger+" (3-candle structural memory) | 2x ATR stop / 5x ATR target",
  timestamp:now,version:CURRENT_SIGNAL_VERSION,entryCandleTimestamp:candleTimestamp,
  entry1Trigger:structuralTrigger??undefined,pivotLevel:pivotLevel??undefined,macdHistogram:structural.macdHistogram??undefined,previousMacdHistogram:structural.previousMacdHistogram??undefined,
  context:{dailyDirection:direction,entry1Direction:direction,closed4hTimestamp:candleTimestamp,entry1Trigger:structuralTrigger??undefined,pivotLevel:pivotLevel??undefined,macdHistogram:structural.macdHistogram??undefined,previousMacdHistogram:structural.previousMacdHistogram??undefined,dailyPivotTimestamp:daily.at(-1)?.timestamp}
 };
 debug.push("[TRIGGER] ENTRY_1 "+direction+" via "+structuralTrigger+" (3-candle structural memory)");
 debug.push("[STOP] "+priceRound(signal.stop)+" | 2x 4H ATR(14)");
 debug.push("[TARGET] "+priceRound(signal.tp2)+" | 5x 4H ATR(14), single full target");
 debug.push("[SIGNAL] "+signal.direction+" entry="+priceRound(signal.entry)+" SL="+priceRound(signal.stop)+" TP="+priceRound(signal.tp2));
 const market=getMarketSnapshot(pair,candles1h,candles4h,candles15m);
 market.trendlinePrice=trendline?.price??market.trendlinePrice??null;
 market.trendlineDistancePct=trendlineDistancePct;
 market.strategyActivity=activity;
 return{signal,market,debug};
}

/** Reprice a candidate at the actual next 4H candle open, matching the replay fill. */
export function applyNext4HOpenFill(signal:Signal,candles4h:Candle[],nextOpen:number):Signal {
 const volatility=atr(candles4h,14);
 if(!Number.isFinite(nextOpen)||nextOpen<=0||!Number.isFinite(volatility)||volatility<=0)throw new Error("Cannot apply next-4H-open fill: invalid open or ATR");
 signal.entry=nextOpen;
 signal.stop=signal.direction==="LONG"?nextOpen-2*volatility:nextOpen+2*volatility;
 const target=signal.direction==="LONG"?nextOpen+TARGET_ATR_MULTIPLIER*volatility:nextOpen-TARGET_ATR_MULTIPLIER*volatility;
 signal.tp1=target;signal.tp2=target;signal.rr=2.5;
 signal.expectedMove=Math.round(Math.abs(target-nextOpen)/nextOpen*1000)/10;
 signal.reason=signal.direction+" | completed daily EMA8/21 + closed 4H Stoch RSI extreme + %K slope confirmation"+(signal.entry1Trigger?" + "+signal.entry1Trigger:"")+" | filled at next 4H open; 2x ATR stop / 5x ATR target";
 return signal;
}

// Display-only trendline diagnostic. It does not gate or alter V29 signals.
function getDisplayTrendline(candles:Candle[],direction:"LONG"|"SHORT"):{price:number}|null{
 if(candles.length<20)return null;
 const pivots:{index:number;price:number}[]=[];
 for(let i=3;i<candles.length-3;i++){
  const current=candles[i];
  const swingLow=current.low<candles[i-1].low&&current.low<candles[i-2].low&&current.low<candles[i+1].low&&current.low<candles[i+2].low;
  const swingHigh=current.high>candles[i-1].high&&current.high>candles[i-2].high&&current.high>candles[i+1].high&&current.high>candles[i+2].high;
  if(direction==="LONG"&&swingLow)pivots.push({index:i,price:current.low});
  if(direction==="SHORT"&&swingHigh)pivots.push({index:i,price:current.high});
 }
 if(pivots.length<3)return null;
 const recent=pivots.slice(-5),n=recent.length;
 const sumX=recent.reduce((sum,p)=>sum+p.index,0),sumY=recent.reduce((sum,p)=>sum+p.price,0);
 const sumXY=recent.reduce((sum,p)=>sum+p.index*p.price,0),sumX2=recent.reduce((sum,p)=>sum+p.index*p.index,0);
 const denominator=n*sumX2-sumX*sumX;
 if(!Number.isFinite(denominator)||denominator===0)return null;
 const slope=(n*sumXY-sumX*sumY)/denominator,intercept=(sumY-slope*sumX)/n;
 const price=slope*(candles.length-1)+intercept;
 return Number.isFinite(price)&&price>0?{price}:null;
}

// --- MARKET SNAPSHOT ---
export function getMarketSnapshot(pair:string,_candles1h:Candle[],candles4h:Candle[],_candles15m:Candle[]):any{
 const bars=[...candles4h],dailyCandles=aggregateTo1D(bars),macro=trend1DMacro(dailyCandles),q=bars.map(x=>x.close),dq=dailyCandles.map(x=>x.close);
 const st=stochRsi(q),st1=stochRsi(dq),e8=ema(dq,8).at(-1)??0,e21=ema(dq,21).at(-1)??0;
 const direction=macro.direction??null,rv=rsi(q),av=adx(bars),volatility=atr(bars,14);
 const trendline=direction?getDisplayTrendline(bars,direction):null;
 const trendlinePrice=trendline?.price??null;
 const trendlineDistancePct=trendlinePrice!==null&&trendlinePrice>0?Math.abs((bars.at(-1)?.close??0)-trendlinePrice)/trendlinePrice*100:null;
 const extreme=direction==="LONG"?st.k<20:direction==="SHORT"?st.k>80:false;
 const previousSt=q.length>1?stochRsi(q.slice(0,-1)):null;
 const stochTurning=!!direction&&!!previousSt&&isStochSlopeAligned(direction,st.k,previousSt.k);
 const structural=evaluateEntry1StructuralState(bars,dailyCandles);
 const structuralReady=direction==="SHORT"?structural.shortReady:direction==="LONG"?structural.longReady:false;
 return{
  pair,price:bars.at(-1)?.close??0,timestamp:Date.now(),
  trend:direction==="LONG"?"BULL":direction==="SHORT"?"BEAR":"NEUTRAL",regime:"NOT_USED",
  dailyDirection:direction,entry1Direction:direction,alignedDirection:direction,dailyStrength:macro.strength,
  dailyClose:dq.at(-1)??0,dailyE8:e8,dailyE21:e21,ema8_1d:e8,ema21_1d:e21,
  stochK:st.k,stochD:st.d,stochK4h:st.k,stochD4h:st.d,stochK4hPrevious:previousSt?.k??null,stochSlopeAligned:stochTurning,stochK1d:st1.k,stochD1d:st1.d,
  adx:av,rsi:rv,atr4h:volatility,trendlinePrice,trendlineDistancePct,distToTrendline:trendlineDistancePct,
  sizeMultiplier:1,momentumAligned:null,exhaustion:null,
  pivotRejection:direction==="SHORT"?structural.shortPivotLevel!==null:direction==="LONG"?structural.longPivotLevel!==null:false,
  macdExhaustion:direction==="SHORT"?structural.shortMacdExhaustion:direction==="LONG"?structural.longMacdExhaustion:false,
  structuralTrigger:direction==="SHORT"?structural.shortTrigger:direction==="LONG"?structural.longTrigger:null,
  dailyPivots:structural.pivots,macdHistogram:structural.macdHistogram,previousMacdHistogram:structural.previousMacdHistogram,
  strategyStatus:!direction?"WAIT — completed daily EMA8/21 unavailable":!extreme?"WAIT — waiting for 4H Stoch RSI K "+(direction==="LONG"?"below 20":"above 80"):!stochTurning?"WAIT — 4H Stoch RSI %K has not turned in trade direction":!structuralReady?"WAIT — neither daily pivot rejection nor MACD exhaustion":"READY — V29 base + %K slope + "+(direction==="SHORT"?structural.shortTrigger:structural.longTrigger)
 };
}

// --- VALIDITY ---
export interface ValidityCheck{valid:boolean;reason:string;exited:boolean}
export function isSignalStillValid(signal:Signal,p:number,_now:number=Date.now()):ValidityCheck{
 if((signal.direction==="LONG"&&p<=signal.stop)||(signal.direction==="SHORT"&&p>=signal.stop))return{valid:false,reason:"sl_hit",exited:true};
 const tp=signal.tp2??signal.tp1;
 if((signal.direction==="LONG"&&p>=tp)||(signal.direction==="SHORT"&&p<=tp))return{valid:false,reason:"tp_hit",exited:true};
 return{valid:true,reason:"active",exited:false};
}

export function filterExpiredSignals(signals:Signal[],prices:Record<string,number>,now?:number){const active:Signal[]=[],exited:{signal:Signal;reason:string}[]=[];for(const s of signals){const p=prices[s.pair];if(p===undefined){active.push(s);continue}const v=isSignalStillValid(s,p,now);if(v.valid)active.push(s);else exited.push({signal:s,reason:v.reason});}return{active,exited};}
export type TradeStatus="ACTIVE"|"TP_HIT"|"SL_HIT"|"EXPIRED";
export function checkTradeStatus(s:Signal,p:number,now=Date.now()):TradeStatus{const v=isSignalStillValid(s,p,now);if(v.reason==="sl_hit")return"SL_HIT";if(v.reason==="tp_hit")return"TP_HIT";return"ACTIVE";}
export interface HoldResult{shouldHold:boolean;reason:string;managementState:"STAY"|"EXIT";recommendation:"STAY IN TRADE"|"EXIT TRADE";newStop?:number;exitPrice?:number;fourHDirection:Direction|null;momentumAligned:boolean|null;profitable:boolean|null}
export function shouldHold(s:Signal,c:Candle[],p:number,now=Date.now(),_lastExitAlertAt?:number):HoldResult{
 const bars=[...c].sort((a,b)=>a.timestamp-b.timestamp);
 const stop=Number(s.stop),target=Number(s.tp2??s.tp1);
 const entryCandleTimestamp=Number(s.entryCandleTimestamp??s.context?.closed4hTimestamp??0);
 const postEntryBars=bars.filter(bar=>entryCandleTimestamp>0?bar.timestamp>entryCandleTimestamp:bar.timestamp>=s.timestamp);
 let candleExit:"sl_hit"|"tp_hit"|null=null;
 for(const bar of postEntryBars){
  const stopTouched=s.direction==="LONG"?bar.low<=stop:bar.high>=stop;
  const targetTouched=s.direction==="LONG"?bar.high>=target:bar.low<=target;
  if(stopTouched){candleExit="sl_hit";break;}
  if(targetTouched){candleExit="tp_hit";break;}
 }
 const stopTouchedByPrice=s.direction==="LONG"?p<=stop:p>=stop;
 const targetTouchedByPrice=s.direction==="LONG"?p>=target:p<=target;
 const profitable=s.direction==="LONG"?p>s.entry:p<s.entry;
 // Scan post-entry 4H candles chronologically. If both levels are touched in
 // one candle, the stop wins. Only use the live ticker if no completed candle
 // has already resolved the trade.
 if(candleExit==="sl_hit"||(!candleExit&&stopTouchedByPrice))
  return{shouldHold:false,reason:"sl_hit",managementState:"EXIT",recommendation:"EXIT TRADE",exitPrice:stop,fourHDirection:null,momentumAligned:null,profitable};
 if(candleExit==="tp_hit"||(!candleExit&&targetTouchedByPrice))
  return{shouldHold:false,reason:"tp_hit",managementState:"EXIT",recommendation:"EXIT TRADE",exitPrice:target,fourHDirection:null,momentumAligned:null,profitable};
 return{shouldHold:true,reason:"fixed_2x_atr_stop_5x_atr_target_only",managementState:"STAY",recommendation:"STAY IN TRADE",fourHDirection:null,momentumAligned:null,profitable};
}
