// lib/strategy.ts — v28 "Trendline Break: StochRSI Timing + Position Build"
// ============================================================
// Architecture: stateful trendline, TV-exact StochRSI
// EXIT: Stoch extreme opposite (matches chart)
// ALERTS: ENTRY_1, ENTRY_2 and ADD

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
 type:"ENTRY_1"|"ENTRY_2"|"ADD"|"REVERSAL_SHORT"|"REVERSAL_LONG";
 orderType?:"MARKET"|"LIMIT";
 signalClass:"TREND"|"REVERSAL"; sizeMultiplier:0.5|1;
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
interface HysteresisState { lastSignalType: "ENTRY_1" | "ENTRY_2" | "ADD"; lastSignalPrice: number; lastSignalCandleTimestamp: number; }
const hysteresisStore: Map<string, HysteresisState> = new Map();
const HYSTERESIS_BAND = 0.005;
function isHysteresisBlocked(pair:string,type:"ENTRY_1"|"ENTRY_2"|"ADD",price:number,candleTimestamp:number):boolean {
 const previous=hysteresisStore.get(pair);
 if(!previous||previous.lastSignalType!==type||previous.lastSignalCandleTimestamp!==candleTimestamp||previous.lastSignalPrice<=0)return false;
 return Math.abs(price-previous.lastSignalPrice)/previous.lastSignalPrice<HYSTERESIS_BAND;
}
export function setHysteresis(pair:string,type:"ENTRY_1"|"ENTRY_2"|"ADD",price:number,candleTimestamp:number):void {
 hysteresisStore.set(pair,{lastSignalType:type,lastSignalPrice:price,lastSignalCandleTimestamp:candleTimestamp});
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
  const len = candles.length;
  if (len < 20) return null;
  
  const pivots = findPivots(candles, direction);
  if (pivots.length < 3) return null;
  
  const recentPivots = pivots.slice(-5);
  const now = candles[candles.length - 1].timestamp;
  
  const stateKey = `${pair}:${track}:${direction}`;
  const existing = trendlineStore.get(stateKey);
  const maxAge = 7 * 24 * 60 * 60 * 1000;
  
  if (existing && existing.direction === direction && (now - existing.lastUpdated) < maxAge) {
    const lastPivot = recentPivots[recentPivots.length - 1];
    const projectedPrice = existing.slope * lastPivot.index + existing.intercept;
    const deviation = Math.abs(lastPivot.price - projectedPrice) / projectedPrice;
    
    if (deviation < 0.02) {
      const currentIndex = len - 1;
      const price = existing.slope * currentIndex + existing.intercept;
      return { price, r2: 0.85, age: now - existing.lastUpdated };
    }
  }
  
  const n = recentPivots.length;
  const sumX = recentPivots.reduce((s, p) => s + p.index, 0);
  const sumY = recentPivots.reduce((s, p) => s + p.price, 0);
  const sumXY = recentPivots.reduce((s, p) => s + p.index * p.price, 0);
  const sumX2 = recentPivots.reduce((s, p) => s + p.index * p.index, 0);
  
  const slope = (n * sumXY - sumX * sumY) / (n * sumX2 - sumX * sumX);
  const intercept = (sumY - slope * sumX) / n;
  
  const yMean = sumY / n;
  const ssTotal = recentPivots.reduce((s, p) => s + Math.pow(p.price - yMean, 2), 0);
  const ssResidual = recentPivots.reduce((s, p) => s + Math.pow(p.price - (slope * p.index + intercept), 2), 0);
  const r2 = ssTotal === 0 ? 0 : 1 - (ssResidual / ssTotal);
  
  trendlineStore.set(stateKey, {
    slope,
    intercept,
    pivots: recentPivots,
    lastUpdated: now,
    direction,
  });
  
  const currentIndex = len - 1;
  const price = slope * currentIndex + intercept;
  
  return { price, r2: Math.round(r2 * 100) / 100, age: 0 };
}

// --- 1D TREND ---
// Daily EMA8/21 is the macro direction for ENTRY_2 and ADD.
// DAILY MACRO: slower EMA8/21 direction used by ENTRY_2, ADD and daily reversal exits.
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
 const dailyCandles=aggregateTo1D(bars),macro=trend1DMacro(dailyCandles),fast=trend1DFast(dailyCandles);
 const closes=bars.map(x=>x.close),st=stochRsi(closes),av=adx(bars);
 // ENTRY_1 uses a fast-direction 4H trendline; ENTRY_2 and ADD use the macro-direction line.
 const entry1TradeDirection:Direction|null=fast.direction;

 const trendlineFast=fast.direction?getTrendline(pair,bars,fast.direction,"FAST"):null;
 const trendlineMacro=macro.direction?getTrendline(pair,bars,macro.direction,"MACRO"):null;
 const fastTrendlineDistancePct=trendlineFast&&trendlineFast.price>0?(price-trendlineFast.price)/trendlineFast.price*100:null;
 const macroTrendlineDistancePct=trendlineMacro&&trendlineMacro.price>0?(price-trendlineMacro.price)/trendlineMacro.price*100:null;
 const nearFast=fastTrendlineDistancePct!==null&&Math.abs(fastTrendlineDistancePct)<1.2;
 const nearMacro=macroTrendlineDistancePct!==null&&Math.abs(macroTrendlineDistancePct)<1.2;
 const stochExtremeFast=!!entry1TradeDirection&&((entry1TradeDirection==="LONG"&&st.k<20)||(entry1TradeDirection==="SHORT"&&st.k>80));
 const stochTurningMacro=macro.direction==="LONG"?st.k>st.d:macro.direction==="SHORT"?st.k<st.d:false;
 const stochExtremeMacro=macro.direction==="LONG"?st.k<20:macro.direction==="SHORT"?st.k>80:false;
 const hardCap=st.k>95||st.k<5;
 const e5=ema(closes,5).at(-1)??0,e13=ema(closes,13).at(-1)??0;
 const fourHDirection=e5>e13?"LONG":e5<e13?"SHORT":null;
 const momentumAligned=!!macro.direction&&fourHDirection===macro.direction;

 const entry1Ready=!!entry1TradeDirection&&nearFast&&stochExtremeFast&&!hardCap;
 const entry2Ready=!!macro.direction&&nearMacro&&stochTurningMacro&&!stochExtremeMacro&&!hardCap;
 const last=bars.at(-1),prev=bars.at(-2);
 const beyond=macro.direction==="LONG"?!!trendlineMacro&&price>trendlineMacro.price*1.008:macro.direction==="SHORT"?!!trendlineMacro&&price<trendlineMacro.price*0.992:false;
 const confirming=!!last&&!!prev&&(macro.direction==="LONG"?last.close>last.open&&last.close>prev.close:macro.direction==="SHORT"?last.close<last.open&&last.close<prev.close:false);
 const e8=ema(closes,8),e21=ema(closes,21);
 const emaAligned=macro.direction==="LONG"?price>(e8.at(-1)??0)&&price>(e21.at(-1)??0):macro.direction==="SHORT"?price<(e8.at(-1)??0)&&price<(e21.at(-1)??0):false;
 const activePairPosition=activeSignals.some(x=>x.pair===pair);
 const activeMatch=!!macro.direction&&activeSignals.some(x=>x.pair===pair&&x.direction===macro.direction);
 const activePosition=activeSignals.find(x=>x.pair===pair&&x.direction===macro.direction);
 const activeTarget=activePosition?.tp1??activePosition?.tp2??activePosition?.target;
 const activeTargetHit=typeof activeTarget==="number"&&(macro.direction==="LONG"?price>=activeTarget:macro.direction==="SHORT"?price<=activeTarget:false);
 const entry2Continuation=activeMatch&&activeSignals.some(x=>x.pair===pair&&x.direction===macro.direction&&x.type==="ENTRY_1");
 const volUp=!!last&&last.volume>avg(bars.slice(-10).map(x=>x.volume))*1.3;
 const stochMomentum=macro.direction==="LONG"?st.k>st.d:macro.direction==="SHORT"?st.k<st.d:false;
 const adxStrong=av>20;
 let rawType:"ENTRY_1"|"ENTRY_2"|"ADD"|null=null,direction:Direction|null=null;
 if(entry1Ready&&!activePairPosition){rawType="ENTRY_1";direction=entry1TradeDirection;}
 else if(entry2Ready&&(!activePairPosition||entry2Continuation)){rawType="ENTRY_2";direction=macro.direction;}
 else if(activeMatch&&macro.direction&&trendlineMacro&&beyond&&confirming&&emaAligned&&(volUp||stochMomentum||adxStrong)&&!hardCap){if(!activeTargetHit){rawType="ADD";direction=macro.direction;}}
 const regime=computeRegime(bars),missing:string[]=[];
 if(!macro.direction)missing.push("Daily macro EMA8/21 unavailable: ENTRY_2 and ADD unavailable");
 if(!trendlineFast&&!trendlineMacro)missing.push("directional 4H trendline unavailable");
 if(!nearFast)missing.push("ENTRY_1 outside 1.2% fast-direction 4H trendline proximity");
 if(!nearMacro)missing.push("ENTRY_2/ADD outside 1.2% macro-direction 4H trendline proximity");
 if(!entry1TradeDirection)missing.push("ENTRY_1 fast daily bias unavailable: requires EMA5/13 stack, price vs EMA5 and EMA5 slope");
 if(!stochExtremeFast)missing.push("ENTRY_1 Stoch extreme not met");
 if(!stochTurningMacro||stochExtremeMacro)missing.push("ENTRY_2 requires a Stoch turn outside its directional extreme");
 if(!activeMatch)missing.push("ADD requires an active same-direction position");
 if(activeTargetHit)missing.push("ADD blocked: original active trade target crossed (tp_hit)");
 if(hardCap)missing.push("hard Stoch exhaustion cap");
 if(!rawType)missing.push("V28 stage trigger not met");
 const selectedTrendline=rawType==="ENTRY_1"?trendlineFast:trendlineMacro;
 return {direction,zone:null,trendlineSlope:0,trendline:selectedTrendline?{price:selectedTrendline.price,distancePct:Math.abs(rawType==="ENTRY_1"?(fastTrendlineDistancePct??Infinity):(macroTrendlineDistancePct??Infinity)),r2:selectedTrendline.r2,reason:rawType==="ENTRY_1"?"V28 fast-direction 4H trendline":"V28 macro-direction 4H trendline"}:null,trendlines:{fast:trendlineFast?{price:trendlineFast.price,distancePct:fastTrendlineDistancePct}:null,macro:trendlineMacro?{price:trendlineMacro.price,distancePct:macroTrendlineDistancePct}:null},alignment:{daily:macro.direction,entry1Daily:fast.direction,fourH:fourHDirection,regime:regime.state,sizeMultiplier:regime.sizeMultiplier,momentumAligned,exhaustion:hardCap?"Stoch hard cap":null},momentumAligned,exhaustion:hardCap?"Stoch hard cap":null,filtersPass:!hardCap,trigger:{entry1:rawType==="ENTRY_1",entry2:rawType==="ENTRY_2",add:rawType==="ADD",signalType:rawType,nearTrendline:nearFast||nearMacro,stochExtreme:stochExtremeFast,stochTurning:stochTurningMacro,beyondTrendline:beyond,confirming,emaAligned,volUp,stochMomentum,adxStrong,entry1Reason:entry1Ready?"Fast daily bias + directional 4H Stoch extreme + fast-direction trendline proximity":"not_ready",entry2Reason:entry2Ready?"Daily macro EMA8/21 + macro-direction trendline proximity + Stoch turn outside directional extreme":"not_ready",addMomentumConfirmed:volUp||stochMomentum||adxStrong},stopCalc:null,missing:[...new Set(missing)],allPassed:!!rawType};
}
export function generateSignal(pair:string,candles1h:Candle[],candles4h:Candle[],candles15m:Candle[],currentPrice?:number,nowOverride?:number,_lastBreakout?:any,_entry1State?:any,_entry2AlreadyFired=false,_activeSignals:Array<{pair:string;direction:"LONG"|"SHORT";type?:string;tp1?:number;tp2?:number;target?:number}> =[]):SignalResult{
 const debug:string[]=[],bars=[...candles4h],now=nowOverride??Date.now();
 if(bars.length<30){debug.push("[WAIT] Insufficient 4H candle data");return{market:getMarketSnapshot(pair,candles1h,candles4h,candles15m),debug};}
 const dailyCandles=aggregateTo1D(bars),macro=trend1DMacro(dailyCandles),fast=trend1DFast(dailyCandles),regime=computeRegime(bars);
 debug.push("[DAILY] MACRO EMA8/21="+(macro.direction??"NONE")+" | FAST EMA5/13+PRICE+SLOPE="+(fast.direction??"NEUTRAL")+" | size="+Math.round(regime.sizeMultiplier*100)+"%");
 const price=currentPrice??bars.at(-1)!.close,closes=bars.map(x=>x.close),st=stochRsi(closes),rv=rsi(closes),av=adx(bars);
 const entry1TradeDirection:Direction|null=fast.direction;

 const trendlineFast=fast.direction?getTrendline(pair,bars,fast.direction,"FAST"):null;
 const trendlineMacro=macro.direction?getTrendline(pair,bars,macro.direction,"MACRO"):null;
 const fastTrendlineDistancePct=trendlineFast&&trendlineFast.price>0?(price-trendlineFast.price)/trendlineFast.price*100:null;
 const macroTrendlineDistancePct=trendlineMacro&&trendlineMacro.price>0?(price-trendlineMacro.price)/trendlineMacro.price*100:null;
 const nearFast=fastTrendlineDistancePct!==null&&Math.abs(fastTrendlineDistancePct)<1.2;
 const nearMacro=macroTrendlineDistancePct!==null&&Math.abs(macroTrendlineDistancePct)<1.2;
 const stochExtremeFast=!!entry1TradeDirection&&((entry1TradeDirection==="LONG"&&st.k<20)||(entry1TradeDirection==="SHORT"&&st.k>80));
 const stochTurningMacro=macro.direction==="LONG"?st.k>st.d:macro.direction==="SHORT"?st.k<st.d:false;
 const stochExtremeMacro=macro.direction==="LONG"?st.k<20:macro.direction==="SHORT"?st.k>80:false;
 const hardCap=st.k>95||st.k<5;
 const e5_4h=ema(closes,5).at(-1)??0,e13_4h=ema(closes,13).at(-1)??0;
 const fourHDirection=e5_4h>e13_4h?"LONG":e5_4h<e13_4h?"SHORT":null;
 const momentumAligned=!!macro.direction&&fourHDirection===macro.direction;

 const entry1Eligible=!!entry1TradeDirection&&nearFast&&stochExtremeFast&&!hardCap;
 const entry2Eligible=!!macro.direction&&nearMacro&&stochTurningMacro&&!stochExtremeMacro&&!hardCap;
 const last=bars.at(-1)!,prev=bars.at(-2)!;
 const beyondTrendline=macro.direction==="LONG"?!!trendlineMacro&&price>trendlineMacro.price*1.008:macro.direction==="SHORT"?!!trendlineMacro&&price<trendlineMacro.price*0.992:false;
 const confirming=macro.direction==="LONG"?last.close>last.open&&last.close>prev.close:macro.direction==="SHORT"?last.close<last.open&&last.close<prev.close:false;
 const ema8_4h=ema(closes,8),ema21_4h=ema(closes,21);
 const emaAligned=macro.direction==="LONG"?price>(ema8_4h.at(-1)??0)&&price>(ema21_4h.at(-1)??0):macro.direction==="SHORT"?price<(ema8_4h.at(-1)??0)&&price<(ema21_4h.at(-1)??0):false;
 const activePairPosition=_activeSignals.some(x=>x.pair===pair);
 const activeMatch=!!macro.direction&&_activeSignals.some(x=>x.pair===pair&&x.direction===macro.direction);
 const activePosition=_activeSignals.find(x=>x.pair===pair&&x.direction===macro.direction);
 const activeTarget=activePosition?.tp1??activePosition?.tp2??activePosition?.target;
 const activeTargetHit=typeof activeTarget==="number"&&(macro.direction==="LONG"?price>=activeTarget:macro.direction==="SHORT"?price<=activeTarget:false);
 if(activeTargetHit)debug.push("[ADD BLOCKED] Original active trade target crossed; expected tp_hit lifecycle exit");
 const entry2Continuation=activeMatch&&_activeSignals.some(x=>x.pair===pair&&x.direction===macro.direction&&x.type==="ENTRY_1");
 const volUp=last.volume>avg(bars.slice(-10).map(x=>x.volume))*1.3;
 const stochMomentum=macro.direction==="LONG"?st.k>st.d:macro.direction==="SHORT"?st.k<st.d:false;
 const adxStrong=av>20;
 let rawType:"ENTRY_1"|"ENTRY_2"|"ADD"|null=null;
 let rawDirection:Direction|null=null;
 if(entry1Eligible&&!activePairPosition){rawType="ENTRY_1";rawDirection=entry1TradeDirection;}
 else if(entry2Eligible&&(!activePairPosition||entry2Continuation)){rawType="ENTRY_2";rawDirection=macro.direction;}
 else if(activeMatch&&macro.direction&&trendlineMacro&&beyondTrendline&&confirming&&emaAligned&&(volUp||stochMomentum||adxStrong)&&!hardCap){if(!activeTargetHit){rawType="ADD";rawDirection=macro.direction;}}
 debug.push("[V28] "+pair+" | DAILY_MACRO="+(macro.direction??"NONE")+" FAST_BIAS="+(fast.direction??"NEUTRAL")+" (EMA5="+fast.ema5.toFixed(4)+" EMA13="+fast.ema13.toFixed(4)+" priceVsEMA5="+(fast.priceAboveEma5?"ABOVE":"BELOW")+" slope="+(fast.slopeUp?"UP":"DOWN")+") | ENTRY_1="+entry1TradeDirection+" | FastTL Dist="+(fastTrendlineDistancePct===null?"N/A":fastTrendlineDistancePct.toFixed(2)+"%")+" | MacroTL Dist="+(macroTrendlineDistancePct===null?"N/A":macroTrendlineDistancePct.toFixed(2)+"%")+" | Stoch="+st.k+" | Type="+rawType);
 if(rawType)debug.push("[TRIGGER] "+rawType+" "+rawDirection);
 const finalType=rawType;
 const candleTimestamp=bars.at(-1)!.timestamp;
 if(finalType&&isHysteresisBlocked(pair,finalType,price,candleTimestamp)){debug.push("[HYSTERESIS] Duplicate "+finalType+" suppressed on same 4H candle (<0.5% price move)");return{market:getMarketSnapshot(pair,candles1h,candles4h,candles15m),debug};}
 if(!finalType){debug.push("[WAIT] No V28 dual-track trendline/Stoch trigger");return{market:getMarketSnapshot(pair,candles1h,candles4h,candles15m),debug};}
 const signalDirection:Direction|null=finalType==="ENTRY_1"?entry1TradeDirection:macro.direction;
 if(!signalDirection){debug.push("[WAIT] No directional setup available");return{market:getMarketSnapshot(pair,candles1h,candles4h,candles15m),debug};}
 const finalHardCap=st.k>95||st.k<5;
 if(finalHardCap){debug.push("[WAIT] Stoch hard exhaustion cap for "+signalDirection);return{market:getMarketSnapshot(pair,candles1h,candles4h,candles15m),debug};}
 const signalTl=finalType==="ENTRY_1"?trendlineFast:trendlineMacro;
 if(!signalTl)return{debug:["[SIGNAL BLOCKED] directional 4H trendline unavailable for "+finalType]};
 const avalue=atr(bars,14),recent=bars.slice(-20);
 if(!Number.isFinite(avalue)||avalue<=0)return{debug:["[SIGNAL BLOCKED] invalid ATR"]};
 const low=Math.min(...recent.map(x=>x.low)),high=Math.max(...recent.map(x=>x.high));let stop:number,target:number;
 if(finalType==="ENTRY_1"||finalType==="ENTRY_2"){stop=signalDirection==="LONG"?Math.min(low,price-2*avalue):Math.max(high,price+2*avalue);target=signalDirection==="LONG"?price+5*avalue:price-5*avalue;}
 else{stop=signalDirection==="LONG"?Math.min(signalTl.price*0.995,price-1.5*avalue):Math.max(signalTl.price*1.005,price+1.5*avalue);const floor=signalDirection==="LONG"?price+(price-stop)*MIN_RR:price-(stop-price)*MIN_RR;target=signalDirection==="LONG"?Math.max(high,floor):Math.min(low,floor);}
 // Qualify the setup against the original V28 swing/ATR stop before applying
 // the 15x liquidation safety clamp. The clamp protects the live stop; it must
 // not retroactively invalidate a setup that passed V28's original MIN_RR gate.
 const originalStop=stop;
 const originalRisk=signalDirection==="LONG"?price-originalStop:originalStop-price;
 const originalReward=signalDirection==="LONG"?target-price:price-target;
 const originalRr=originalRisk>0?originalReward/originalRisk:NaN;
 if(!Number.isFinite(originalRr)||originalRr<MIN_RR){
  return{debug:["[SIGNAL BLOCKED] R:R "+originalRr.toFixed(2)+" < "+MIN_RR]};
 }

 // Keep the actual protective stop inside the configured 15x liquidation buffer.
 const liquidationPrice=signalDirection==="LONG"
  ? price*(1-1/MAX_LEVERAGE+MAINTENANCE_MARGIN_RATE)
  : price*(1+1/MAX_LEVERAGE-MAINTENANCE_MARGIN_RATE);
 if(signalDirection==="LONG"&&stop<liquidationPrice)stop=liquidationPrice;
 else if(signalDirection==="SHORT"&&stop>liquidationPrice)stop=liquidationPrice;
 const stopClamped=stop!==originalStop;
 const actualRisk=signalDirection==="LONG"?price-stop:stop-price;
 const actualReward=signalDirection==="LONG"?target-price:price-target;
 const actualRr=actualRisk>0?actualReward/actualRisk:NaN;
 if(!Number.isFinite(actualRr)||actualRisk<=0||actualReward<=0){
  return{debug:["[SIGNAL BLOCKED] Invalid protected trade risk/reward"]};
 }
 if(stopClamped)debug.push("[STOP] Clamped to 15x liquidation buffer: "+priceRound(stop)+" (was "+priceRound(originalStop)+")");
 debug.push("[RR] Original V28 R:R="+originalRr.toFixed(2)+" | Protected trade R:R="+actualRr.toFixed(2));
 const size=regime.sizeMultiplier===0.5?0.5:1;
 // TP1 takes 50% off at a 3% favourable underlying-price move. TP2 retains
 // the existing V28 ATR/swing target without changing its calculation.
 const tp1Target=signalDirection==="LONG"?price*1.03:price*0.97;
 const signal:Signal={id:pair+"_"+finalType+"_"+now,pair,direction:signalDirection!,type:finalType,signalClass:"TREND",sizeMultiplier:size,entry:price,stop:stop,tp1:tp1Target,tp2:target,rr:Math.round(actualRr*100)/100,adx:Math.round(av*10)/10,rsi:Math.round(rv*10)/10,stochK:st.k,stochD:st.d,expectedMove:Math.round(Math.abs(target-price)/price*1000)/10,reason:signalDirection+" "+finalType+" | "+(finalType==="ENTRY_1"?"Fast daily EMA5/13 + price vs EMA5 + EMA5 slope, with 4H Stoch extreme":"Daily macro EMA8/21 direction")+" + V28 trigger | "+regime.state,timestamp:now,version:CURRENT_SIGNAL_VERSION,context:{regime:regime.state,trendlinePrice:signalTl.price,momentumAligned,fourHDirection,dailyDirection:macro.direction,entry1Direction:fast.direction}};
 signal.context!.closed4hTimestamp=candleTimestamp;
 debug.push("[STOP] "+priceRound(signal.stop)+" | V28 swing/ATR stop");debug.push("[TARGET] TP1 "+priceRound(signal.tp1)+" | 3% favourable move (50% partial) · TP2 "+priceRound(signal.tp2)+" | existing V28 ATR/swing target");debug.push("[SIGNAL] "+signal.direction+" "+signal.type+" entry="+priceRound(signal.entry)+" SL="+priceRound(signal.stop)+" TP="+priceRound(signal.tp1)+" RR="+signal.rr);
 return{signal,market:getMarketSnapshot(pair,candles1h,candles4h,candles15m),debug};
}

// --- MARKET SNAPSHOT ---
export function getMarketSnapshot(pair:string,_candles1h:Candle[],candles4h:Candle[],_candles15m:Candle[]):any{
 const bars=[...candles4h],dailyCandles=aggregateTo1D(bars),macro=trend1DMacro(dailyCandles),fast=trend1DFast(dailyCandles),reg=computeRegime(bars),q=bars.map(x=>x.close),dq=dailyCandles.map(x=>x.close);
 const st=stochRsi(q),st1=stochRsi(dq),e5=ema(q,5).at(-1)??0,e13=ema(q,13).at(-1)??0,e8=ema(q,8).at(-1)??0,e21=ema(q,21).at(-1)??0;
 const d5=ema(dq,5).at(-1)??0,d8=ema(dq,8).at(-1)??0,d13=ema(dq,13).at(-1)??0,d21=ema(dq,21).at(-1)??0;
 const direction=macro.direction??null,entry1Direction=fast.direction??null,fourHDirection=e5>e13?"LONG":e5<e13?"SHORT":null;
 const momentumAligned=direction?fourHDirection===direction:null,rv=rsi(q),av=adx(bars);
 const hardCap=direction==="LONG"?st.k>95:direction==="SHORT"?st.k<5:false;
 const tl=macro.direction?getTrendline(pair,bars,macro.direction,"MACRO"):fast.direction?getTrendline(pair,bars,fast.direction,"FAST"):null,price=bars.at(-1)?.close??0,trendlineDistancePct=tl&&tl.price>0?Math.abs(price-tl.price)/tl.price*100:null;
 return{pair,price,timestamp:Date.now(),trend:reg.state,regime:reg.state,dailyDirection:macro.direction??null,entry1Direction:fast.direction??null,alignedDirection:macro.direction??null,dailyStrength:macro.strength,dailyClose:dq.at(-1)??0,dailyFastEma5:fast.ema5,dailyFastEma13:fast.ema13,dailyFastPrice:fast.price,dailyFastPriceAboveEma5:fast.priceAboveEma5,dailyFastEma5Slope:fast.slope,dailyFastEma5SlopeUp:fast.slopeUp,dailyE5:d5,dailyE8:d8,dailyE13:d13,dailyE21:d21,ema5_1d:d5,ema8_1d:d8,ema13_1d:d13,ema21_1d:d21,ema5_4h:e5,ema13_4h:e13,ema8_4h:e8,ema21_4h:e21,fourHTacticalDirection:fourHDirection??"NEUTRAL",fourHDirection:fourHDirection??"NEUTRAL",trendlineDistancePct,stochK:st.k,stochD:st.d,stochK4h:st.k,stochD4h:st.d,stochK1d:st1.k,stochD1d:st1.d,adx:av,rsi:rv,trendlinePrice:tl?.price??0,distToTrendline:trendlineDistancePct,sizeMultiplier:reg.sizeMultiplier,momentumAligned,exhaustion:hardCap?"Stoch hard cap":null,strategyStatus:"V28 — DAILY MACRO EMA8/21 "+(direction??"UNAVAILABLE")+" | FAST BIAS EMA5/13+PRICE+SLOPE "+(entry1Direction??"NEUTRAL")};
}

// --- VALIDITY ---
export interface ValidityCheck{valid:boolean;reason:string;exited:boolean}
export function isSignalStillValid(signal:Signal,p:number,now:number=Date.now()):ValidityCheck{
 const ttl=signal.type==="ADD"?4*60*60*1000:24*60*60*1000;
 if(now-signal.timestamp>ttl)return{valid:false,reason:"expired_ttl",exited:true};
 // V28 alerts are MARKET entries by default. Only explicitly pending LIMIT orders can be missed.
 if(signal.orderType==="LIMIT"){
  const entryBuffer=signal.type==="ADD"?1.005:1.02;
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

