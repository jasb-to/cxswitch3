/**
 * Bullish Reversal Watch — research-only, read-only detector.
 *
 * Consumes CLOSED candles and precomputed Stoch RSI K/D values. It does not
 * create trading signals, orders, position changes, or alter V29.
 */
export interface ReversalCandle {
  timestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export type ReversalStage =
  | "NO_SETUP"
  | "REVERSAL_WATCH"
  | "EARLY_BOUNCE"
  | "STRUCTURE_CONFIRMATION"
  | "DAILY_TREND_CONFIRMED";

export interface ReversalWatchInput {
  fourHour: ReversalCandle[];
  daily: ReversalCandle[];
  stochK: number[];
  stochD: number[];
}

export interface ReversalWatchResult {
  stage: ReversalStage;
  score: number;
  dailyBias: "BEARISH" | "BULLISH" | "UNAVAILABLE";
  evidence: string[];
  warnings: string[];
  /** Always false: this module is observation-only. */
  tradeEligible: false;
}

function ema(values: number[], period: number): number[] {
  if (values.length < period) return [];
  const alpha = 2 / (period + 1);
  const result = [values.slice(0, period).reduce((a, b) => a + b, 0) / period];
  for (let i = period; i < values.length; i++) {
    result.push(values[i] * alpha + result[result.length - 1] * (1 - alpha));
  }
  return result;
}

function confirmedPivots(candles: ReversalCandle[]) {
  const lows: number[] = [];
  const highs: number[] = [];
  // Two candles on either side must have closed before a pivot is confirmed.
  for (let i = 2; i < candles.length - 2; i++) {
    const c = candles[i];
    if (c.low < candles[i - 1].low && c.low < candles[i - 2].low &&
        c.low < candles[i + 1].low && c.low < candles[i + 2].low) lows.push(c.low);
    if (c.high > candles[i - 1].high && c.high > candles[i - 2].high &&
        c.high > candles[i + 1].high && c.high > candles[i + 2].high) highs.push(c.high);
  }
  return { lows, highs };
}

function result(
  stage: ReversalStage,
  score: number,
  dailyBias: ReversalWatchResult["dailyBias"],
  evidence: string[],
  warnings: string[] = [],
): ReversalWatchResult {
  return { stage, score, dailyBias, evidence, warnings, tradeEligible: false };
}

/**
 * Stage definitions:
 * - REVERSAL_WATCH: a recent oversold reading has turned upward and K > D.
 * - EARLY_BOUNCE: additionally reclaims rising 4H EMA8.
 * - STRUCTURE_CONFIRMATION: additionally prints a confirmed higher low and
 *   closes above the last confirmed 4H swing high.
 * - DAILY_TREND_CONFIRMED: completed daily EMA8 is above completed daily EMA21.
 *
 * This deliberately separates a possible bounce from a confirmed trend change.
 */
export function evaluateBullishReversalWatch(input: ReversalWatchInput): ReversalWatchResult {
  const { fourHour, daily, stochK, stochD } = input;
  const warnings: string[] = [];
  if (fourHour.length < 30 || daily.length < 22 || stochK.length < 3 || stochD.length < 2) {
    return result("NO_SETUP", 0, "UNAVAILABLE", [], ["Insufficient closed-candle or indicator history"]);
  }
  const valid = [...fourHour, ...daily].every(c =>
    [c.open, c.high, c.low, c.close, c.volume, c.timestamp].every(Number.isFinite) &&
    c.high >= c.low && c.close > 0 && c.volume >= 0
  );
  if (!valid || [...stochK, ...stochD].some(v => !Number.isFinite(v) || v < 0 || v > 100)) {
    return result("NO_SETUP", 0, "UNAVAILABLE", [], ["Invalid candle or Stoch RSI input"]);
  }

  const dailyCloses = daily.map(c => c.close);
  const daily8 = ema(dailyCloses, 8);
  const daily21 = ema(dailyCloses, 21);
  if (!daily8.length || !daily21.length) {
    return result("NO_SETUP", 0, "UNAVAILABLE", [], ["Daily EMA history unavailable"]);
  }
  const dailyBias = daily8.at(-1)! > daily21.at(-1)! ? "BULLISH" : "BEARISH";
  const evidence: string[] = [];
  let score = 0;

  const recentK = stochK.slice(-6);
  const oversoldRecently = recentK.slice(0, -1).some(k => k <= 20);
  const kNow = stochK.at(-1)!;
  const kPrev = stochK.at(-2)!;
  const dNow = stochD.at(-1)!;
  const momentumTurn = oversoldRecently && kNow > kPrev && kNow > dNow;
  if (!momentumTurn) {
    if (!oversoldRecently) warnings.push("No recent 4H Stoch RSI oversold reset");
    else warnings.push("Stoch RSI has not confirmed an upward K-over-D turn");
    return result("NO_SETUP", 0, dailyBias, evidence, warnings);
  }
  score += 30;
  evidence.push("4H Stoch RSI turned upward after a recent K ≤ 20 reset");

  const fourHourCloses = fourHour.map(c => c.close);
  const ema8 = ema(fourHourCloses, 8);
  const close = fourHour.at(-1)!.close;
  const emaNow = ema8.at(-1)!;
  const emaPrev = ema8.at(-2)!;
  const reclaimedRisingEma = close > emaNow && emaNow > emaPrev;
  if (!reclaimedRisingEma) {
    warnings.push("Price has not reclaimed a rising 4H EMA8");
    return result("REVERSAL_WATCH", score, dailyBias, evidence, warnings);
  }
  score += 25;
  evidence.push("4H close reclaimed a rising EMA8");

  const { lows, highs } = confirmedPivots(fourHour);
  const higherLow = lows.length >= 2 && lows.at(-1)! > lows.at(-2)!;
  const swingBreak = highs.length > 0 && close > highs.at(-1)!;
  if (higherLow) {
    score += 20;
    evidence.push("Latest confirmed 4H swing low is higher than the previous swing low");
  } else {
    warnings.push("No confirmed 4H higher low yet");
  }
  if (swingBreak) {
    score += 25;
    evidence.push("4H close broke above the latest confirmed swing high");
  } else {
    warnings.push("No confirmed 4H swing-high break yet");
  }
  if (higherLow && swingBreak) {
    if (dailyBias === "BULLISH") {
      return result("DAILY_TREND_CONFIRMED", 100, dailyBias, [...evidence, "Completed daily EMA8 is above EMA21"], warnings);
    }
    return result("STRUCTURE_CONFIRMATION", score, dailyBias, evidence, warnings);
  }
  return result("EARLY_BOUNCE", score, dailyBias, evidence, warnings);
}
