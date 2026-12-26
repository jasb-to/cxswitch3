import type { Candle } from "../kraken";
import { classifyMarketRegime } from "./regime";
import type {
  Direction,
  MarketFeatures,
  MarketRegimeAssessment,
  StrategyCandidate,
} from "./types";

const MIN_BARS = 60;
const PIVOT_SIDE = 2;
const MIN_RR = 1.5;

export interface AdaptiveEvaluationInput {
  symbol: string;
  timeframe: string;
  /** Closed OHLCV candles only, oldest first. The caller owns closure validation. */
  candles: readonly Candle[];
  now?: number;
}

export interface AdaptiveEvaluationResult {
  symbol: string;
  timeframe: string;
  latestClosedCandleAt: number;
  regime: MarketRegimeAssessment;
  features: MarketFeatures;
  candidates: StrategyCandidate[];
  skippedReason?: string;
}

interface Pivot { index: number; price: number; kind: "HIGH" | "LOW" }
interface Indicators {
  atr: number;
  rsi: number;
  stoch: number;
  ema21: number;
  macd: number;
  macdSignal: number;
  vwap: number;
  volumeRatio: number;
  efficiency: number;
  trendStrength: number;
  volatilityPercentile: number;
}

const finite = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);
const mean = (values: number[]) => values.length ? values.reduce((a, b) => a + b, 0) / values.length : 0;
const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n));

function ema(values: number[], period: number): number[] {
  if (!values.length) return [];
  const alpha = 2 / (period + 1);
  const out = [values[0]];
  for (let i = 1; i < values.length; i++) out.push(values[i] * alpha + out[i - 1] * (1 - alpha));
  return out;
}

function trueRanges(candles: readonly Candle[]): number[] {
  return candles.map((c, i) => {
    if (i === 0) return c.high - c.low;
    const previous = candles[i - 1].close;
    return Math.max(c.high - c.low, Math.abs(c.high - previous), Math.abs(c.low - previous));
  });
}

function rsi(values: number[], period = 14): number {
  if (values.length <= period) return 50;
  let gains = 0, losses = 0;
  for (let i = values.length - period; i < values.length; i++) {
    const change = values[i] - values[i - 1];
    if (change > 0) gains += change;
    else losses -= change;
  }
  if (losses === 0) return gains === 0 ? 50 : 100;
  const rs = (gains / period) / (losses / period);
  return 100 - 100 / (1 + rs);
}

function calculateIndicators(candles: readonly Candle[]): Indicators {
  const closes = candles.map(c => c.close);
  const ranges = trueRanges(candles);
  const atr = mean(ranges.slice(-14));
  const ema12 = ema(closes, 12), ema26 = ema(closes, 26), ema21 = ema(closes, 21);
  const macdSeries = ema12.map((value, i) => value - ema26[i]);
  const macdSignalSeries = ema(macdSeries, 9);
  const recent = candles.slice(-14);
  const highest = Math.max(...recent.map(c => c.high));
  const lowest = Math.min(...recent.map(c => c.low));
  const stoch = highest === lowest ? 50 : ((candles[candles.length - 1].close - lowest) / (highest - lowest)) * 100;
  const volumeWindow = candles.slice(-21, -1);
  const volumeBaseline = mean(volumeWindow.map(c => c.volume));
  const volumeRatio = volumeBaseline > 0 ? candles[candles.length - 1].volume / volumeBaseline : 0;
  const vwapBars = candles.slice(-20);
  const volumeTotal = vwapBars.reduce((sum, c) => sum + c.volume, 0);
  const vwap = volumeTotal > 0
    ? vwapBars.reduce((sum, c) => sum + ((c.high + c.low + c.close) / 3) * c.volume, 0) / volumeTotal
    : candles[candles.length - 1].close;
  const path = closes.slice(-20);
  const netMove = Math.abs(path[path.length - 1] - path[0]);
  const travel = path.slice(1).reduce((sum, value, i) => sum + Math.abs(value - path[i]), 0);
  const efficiency = travel > 0 ? netMove / travel : 0;
  const atrHistory = ranges.slice(-50);
  const volatilityPercentile = atrHistory.filter(value => value <= atr).length / Math.max(1, atrHistory.length);
  const trendStrength = atr > 0 ? clamp(Math.abs(ema21.at(-1)! - ema21[Math.max(0, ema21.length - 6)]) / atr * 10, 0, 100) : 0;
  return {
    atr, rsi: rsi(closes), stoch, ema21: ema21.at(-1)!,
    macd: macdSeries.at(-1)!, macdSignal: macdSignalSeries.at(-1)!,
    vwap, volumeRatio, efficiency, trendStrength, volatilityPercentile,
  };
}

function confirmedPivots(candles: readonly Candle[]): Pivot[] {
  const pivots: Pivot[] = [];
  for (let i = PIVOT_SIDE; i < candles.length - PIVOT_SIDE; i++) {
    const before = candles.slice(i - PIVOT_SIDE, i);
    const after = candles.slice(i + 1, i + PIVOT_SIDE + 1);
    if (before.every(c => candles[i].high > c.high) && after.every(c => candles[i].high > c.high))
      pivots.push({ index: i, price: candles[i].high, kind: "HIGH" });
    if (before.every(c => candles[i].low < c.low) && after.every(c => candles[i].low < c.low))
      pivots.push({ index: i, price: candles[i].low, kind: "LOW" });
  }
  return pivots.sort((a, b) => a.index - b.index);
}

function lastTwo(pivots: Pivot[], kind: Pivot["kind"]): [Pivot, Pivot] | null {
  const selected = pivots.filter(p => p.kind === kind);
  return selected.length < 2 ? null : [selected[selected.length - 2], selected[selected.length - 1]];
}

function candidate(
  input: AdaptiveEvaluationInput,
  regime: MarketRegimeAssessment,
  strategyId: string,
  direction: Direction,
  evidence: string[],
  atr: number,
  stopReference?: number,
): StrategyCandidate | null {
  const last = input.candles[input.candles.length - 1];
  if (!(atr > 0) || !finite(last.close) || last.close <= 0) return null;
  const entry = last.close;
  const defaultDistance = atr * 1.25;
  const stop = direction === "LONG"
    ? Math.min(stopReference ?? entry - defaultDistance, entry - atr * 0.5)
    : Math.max(stopReference ?? entry + defaultDistance, entry + atr * 0.5);
  const risk = Math.abs(entry - stop);
  if (!(risk > 0) || !finite(risk) || stop <= 0) return null;
  const target = direction === "LONG" ? entry + risk * MIN_RR : entry - risk * MIN_RR;
  if (target <= 0 || !finite(target)) return null;
  return {
    id: [strategyId, input.symbol, input.timeframe, direction, last.timestamp].join(":"),
    strategyId,
    symbol: input.symbol,
    timeframe: input.timeframe,
    direction,
    regime: regime.regime,
    setupDetected: true,
    confirmationDetected: true,
    entry,
    stop,
    target,
    rewardRisk: MIN_RR,
    evidence,
    detectedAt: input.now ?? Date.now(),
    entryCandleAt: last.timestamp,
  };
}

function nearestSwingStop(pivots: Pivot[], direction: Direction): number | undefined {
  const kind = direction === "LONG" ? "LOW" : "HIGH";
  const found = pivots.filter(p => p.kind === kind).at(-1);
  return found?.price;
}

/** Deterministic, closed-candle evaluators for the ten selected strategy families. */
export function evaluateAdaptiveStrategies(input: AdaptiveEvaluationInput): AdaptiveEvaluationResult {
  const candles = [...input.candles].sort((a, b) => a.timestamp - b.timestamp);
  const latest = candles.at(-1);
  const empty: AdaptiveEvaluationResult = {
    symbol: input.symbol, timeframe: input.timeframe,
    latestClosedCandleAt: latest?.timestamp ?? 0,
    regime: classifyMarketRegime({}, input.now),
    features: {},
    candidates: [],
  };
  if (!input.symbol || !input.timeframe || candles.length < MIN_BARS) {
    return { ...empty, skippedReason: `At least ${MIN_BARS} closed candles are required.` };
  }
  for (const candle of candles) {
    if (![candle.timestamp, candle.open, candle.high, candle.low, candle.close, candle.volume].every(finite) ||
        candle.timestamp <= 0 || candle.open <= 0 || candle.close <= 0 || candle.low <= 0 ||
        candle.high < Math.max(candle.open, candle.close) || candle.low > Math.min(candle.open, candle.close) ||
        candle.volume < 0) {
      return { ...empty, skippedReason: "Invalid OHLCV candle; evaluation failed closed." };
    }
  }
  for (let i = 1; i < candles.length; i++) {
    if (candles[i].timestamp <= candles[i - 1].timestamp)
      return { ...empty, skippedReason: "Duplicate or non-increasing candle timestamps; evaluation failed closed." };
  }

  const normalizedInput: AdaptiveEvaluationInput = { ...input, candles };
  const last = candles.at(-1)!;
  const previous = candles.at(-2)!;
  const indicators = calculateIndicators(candles);
  if (!(indicators.atr > 0)) return { ...empty, skippedReason: "ATR unavailable; evaluation failed closed." };
  const pivots = confirmedPivots(candles);
  const highs = lastTwo(pivots, "HIGH");
  const lows = lastTwo(pivots, "LOW");
  const structureDirection: Direction | null =
    highs && lows && highs[1].price > highs[0].price && lows[1].price > lows[0].price ? "LONG" :
    highs && lows && highs[1].price < highs[0].price && lows[1].price < lows[0].price ? "SHORT" : null;
  const priorRange = candles.slice(-21, -1);
  const rangeHigh = Math.max(...priorRange.map(c => c.high));
  const rangeLow = Math.min(...priorRange.map(c => c.low));
  const rangeCompressed = (rangeHigh - rangeLow) / last.close < 0.035;
  const volumeExpansion = indicators.volumeRatio >= 1.5;
  const confirmedRangeBreak = last.close > rangeHigh || last.close < rangeLow;
  const features: MarketFeatures = {
    directionalEfficiency: indicators.efficiency,
    trendStrength: indicators.trendStrength,
    volatilityPercentile: indicators.volatilityPercentile,
    rangeCompressed,
    volumeExpansion,
    structureDirection,
    confirmedRangeBreak,
  };
  const regime = classifyMarketRegime(features, input.now);
  const out: StrategyCandidate[] = [];
  const add = (id: string, direction: Direction, evidence: string[], stop?: number) => {
    const item = candidate(normalizedInput, regime, id, direction, evidence, indicators.atr, stop);
    if (item) out.push(item);
  };

  // 1. Market Structure: two confirmed higher highs/lows or lower highs/lows.
  if (structureDirection) {
    add("market-structure", structureDirection, [
      structureDirection === "LONG" ? "Confirmed HH + HL sequence." : "Confirmed LH + LL sequence.",
      "Pivots require two candles on the right; no unconfirmed swing is used.",
    ], nearestSwingStop(pivots, structureDirection));
  }

  // 2. BoS / CoC: only a close beyond the last confirmed protected swing counts.
  const protectedHigh = pivots.filter(p => p.kind === "HIGH").at(-1);
  const protectedLow = pivots.filter(p => p.kind === "LOW").at(-1);
  if (protectedHigh && last.close > protectedHigh.price + indicators.atr * 0.05) {
    const direction: Direction = "LONG";
    add("break-of-structure", direction, [
      `Closed candle broke protected high ${protectedHigh.price}.`,
      structureDirection === "SHORT" ? "Counter-structure break classified as potential CoC." : "Break aligned with or ahead of structure.",
      "Wick-only breaches are ignored.",
    ], nearestSwingStop(pivots, direction));
  } else if (protectedLow && last.close < protectedLow.price - indicators.atr * 0.05) {
    const direction: Direction = "SHORT";
    add("break-of-structure", direction, [
      `Closed candle broke protected low ${protectedLow.price}.`,
      structureDirection === "LONG" ? "Counter-structure break classified as potential CoC." : "Break aligned with or ahead of structure.",
      "Wick-only breaches are ignored.",
    ], nearestSwingStop(pivots, direction));
  }

  // 3. Support/resistance: confirmed swing zone retest with a rejection close.
  const supports = pivots.filter(p => p.kind === "LOW" && p.price < last.close).slice(-8);
  const resistances = pivots.filter(p => p.kind === "HIGH" && p.price > last.close).slice(-8);
  const support = supports.sort((a, b) => Math.abs(last.close - a.price) - Math.abs(last.close - b.price))[0];
  const resistance = resistances.sort((a, b) => Math.abs(last.close - a.price) - Math.abs(last.close - b.price))[0];
  if (support && last.low <= support.price + indicators.atr * 0.25 && last.close > support.price && last.close > last.open) {
    add("support-resistance", "LONG", [`Support rejection at confirmed pivot ${support.price}.`], support.price - indicators.atr * 0.25);
  } else if (resistance && last.high >= resistance.price - indicators.atr * 0.25 && last.close < resistance.price && last.close < last.open) {
    add("support-resistance", "SHORT", [`Resistance rejection at confirmed pivot ${resistance.price}.`], resistance.price + indicators.atr * 0.25);
  }

  // 4. Breakout / retest: consolidation boundary must be cleared by a candle close.
  if (last.close > rangeHigh + indicators.atr * 0.05 && volumeExpansion) {
    add("breakout-patterns", "LONG", ["Closed above the prior 20-candle range.", `Volume ${indicators.volumeRatio.toFixed(2)}x its 20-candle baseline.`], rangeHigh - indicators.atr * 0.25);
  } else if (last.close < rangeLow - indicators.atr * 0.05 && volumeExpansion) {
    add("breakout-patterns", "SHORT", ["Closed below the prior 20-candle range.", `Volume ${indicators.volumeRatio.toFixed(2)}x its 20-candle baseline.`], rangeHigh + indicators.atr * 0.25);
  } else {
    const retestRange = candles.slice(-22, -2);
    const retestHigh = Math.max(...retestRange.map(c => c.high));
    const retestLow = Math.min(...retestRange.map(c => c.low));
    if (previous.close > retestHigh && last.low <= retestHigh + indicators.atr * 0.2 &&
        last.close > retestHigh && last.close > last.open) {
      add("breakout-patterns", "LONG", ["A prior closed candle broke the 20-bar range; the latest closed candle retested and held the boundary."], retestHigh - indicators.atr * 0.25);
    } else if (previous.close < retestLow && last.high >= retestLow - indicators.atr * 0.2 &&
        last.close < retestLow && last.close < last.open) {
      add("breakout-patterns", "SHORT", ["A prior closed candle broke the 20-bar range; the latest closed candle retested and rejected the boundary."], retestLow + indicators.atr * 0.25);
    }
  }

  // 5. Fair Value Gap: detect a recent three-candle imbalance, then require a later retest
  // that leaves part of the gap unfilled and closes back in the gap's direction.
  for (let i = candles.length - 2; i >= Math.max(2, candles.length - 12); i--) {
    const originTwoBack = candles[i - 2];
    const gapCandle = candles[i];
    if (gapCandle.low > originTwoBack.high &&
        gapCandle.low - originTwoBack.high >= indicators.atr * 0.1 &&
        last.low <= gapCandle.low && last.low > originTwoBack.high &&
        last.close > originTwoBack.high && last.close > last.open) {
      add("fair-value-gap", "LONG", [`Bullish FVG ${originTwoBack.high}–${gapCandle.low} retested; the gap was not fully filled.`], originTwoBack.high - indicators.atr * 0.2);
      break;
    }
    if (gapCandle.high < originTwoBack.low &&
        originTwoBack.low - gapCandle.high >= indicators.atr * 0.1 &&
        last.high >= gapCandle.high && last.high < originTwoBack.low &&
        last.close < originTwoBack.low && last.close < last.open) {
      add("fair-value-gap", "SHORT", [`Bearish FVG ${gapCandle.high}–${originTwoBack.low} retested; the gap was not fully filled.`], originTwoBack.low + indicators.atr * 0.2);
      break;
    }
  }

  // 6. Supply/demand order block: identify an earlier opposing origin candle,
  // require a later ATR-qualified displacement, then a separate closed-candle retest.
  for (let i = candles.length - 2; i >= Math.max(6, candles.length - 12); i--) {
    const displacementCandle = candles[i];
    const displacement = displacementCandle.close - displacementCandle.open;
    if (displacement >= indicators.atr * 1.5) {
      const origin = candles.slice(Math.max(0, i - 5), i).reverse().find(c => c.close < c.open);
      if (origin && last.low <= origin.high && last.close > origin.high && last.close > last.open) {
        add("supply-demand-order-blocks", "LONG", [`Bullish displacement ${(displacement / indicators.atr).toFixed(2)} ATR from an opposing origin candle.`, "A later closed candle retested and held the origin zone."], origin.low);
        break;
      }
    } else if (displacement <= -indicators.atr * 1.5) {
      const origin = candles.slice(Math.max(0, i - 5), i).reverse().find(c => c.close > c.open);
      if (origin && last.high >= origin.low && last.close < origin.low && last.close < last.open) {
        add("supply-demand-order-blocks", "SHORT", [`Bearish displacement ${(Math.abs(displacement) / indicators.atr).toFixed(2)} ATR from an opposing origin candle.`, "A later closed candle retested and rejected the origin zone."], origin.high);
        break;
      }
    }
  }

  // 7. Momentum: MACD line/signal and EMA21 direction must agree.
  if (indicators.macd > indicators.macdSignal && last.close > indicators.ema21) {
    add("momentum-indicators", "LONG", ["MACD line above signal and close above EMA21."]);
  } else if (indicators.macd < indicators.macdSignal && last.close < indicators.ema21) {
    add("momentum-indicators", "SHORT", ["MACD line below signal and close below EMA21."]);
  }

  // 8. Oscillators: extreme plus a confirmed one-candle RSI/Stochastic turn.
  const priorRsi = rsi(candles.slice(0, -1).map(c => c.close));
  const priorCloses = candles.slice(0, -1).map(c => c.close);
  const priorOscRsi = rsi(priorCloses);
  if (indicators.rsi <= 35 && indicators.rsi > priorOscRsi && indicators.stoch < 35) {
    add("oscillators", "LONG", [`RSI ${indicators.rsi.toFixed(1)} turning up from oversold; Stochastic below 35.`]);
  } else if (indicators.rsi >= 65 && indicators.rsi < priorRsi && indicators.stoch > 65) {
    add("oscillators", "SHORT", [`RSI ${indicators.rsi.toFixed(1)} turning down from overbought; Stochastic above 65.`]);
  }

  // 9. Divergence: compare two confirmed price pivots and their RSI values at pivot time.
  const lowPivots = pivots.filter(p => p.kind === "LOW").slice(-2);
  const highPivots = pivots.filter(p => p.kind === "HIGH").slice(-2);
  const rsiAt = (index: number) => rsi(candles.slice(0, index + 1).map(c => c.close));
  if (lowPivots.length === 2) {
    const [a, b] = lowPivots;
    if (b.price < a.price && rsiAt(b.index) > rsiAt(a.index) + 3) {
      add("divergence", "LONG", ["Confirmed bullish RSI divergence: lower price low, higher RSI low."]);
    }
  }
  if (highPivots.length === 2) {
    const [a, b] = highPivots;
    if (b.price > a.price && rsiAt(b.index) < rsiAt(a.index) - 3) {
      add("divergence", "SHORT", ["Confirmed bearish RSI divergence: higher price high, lower RSI high."]);
    }
  }

  // 10. Volume analysis: rolling VWAP reclaim/loss plus abnormal participation.
  if (volumeExpansion && previous.close <= indicators.vwap && last.close > indicators.vwap) {
    add("volume-analysis", "LONG", [`Volume expansion ${indicators.volumeRatio.toFixed(2)}x; close reclaimed rolling 20-bar VWAP.`]);
  } else if (volumeExpansion && previous.close >= indicators.vwap && last.close < indicators.vwap) {
    add("volume-analysis", "SHORT", [`Volume expansion ${indicators.volumeRatio.toFixed(2)}x; close lost rolling 20-bar VWAP.`]);
  }

  return {
    symbol: input.symbol,
    timeframe: input.timeframe,
    latestClosedCandleAt: last.timestamp,
    regime,
    features,
    candidates: out,
    ...(out.length === 0 ? { skippedReason: "No selected strategy produced a qualifying setup on the latest closed candle." } : {}),
  };
}
