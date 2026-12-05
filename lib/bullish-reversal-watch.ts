/**
 * Directional Reversal Watch — research-only, read-only detector.
 *
 * Consumes CLOSED candles and precomputed Stoch RSI K/D series. It does not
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
export type ReversalDirection = "LONG" | "SHORT";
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
  direction: ReversalDirection;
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
  for (let i = period; i < values.length; i++) result.push(values[i] * alpha + result[result.length - 1] * (1 - alpha));
  return result;
}
function confirmedPivots(candles: ReversalCandle[]) {
  const lows: number[] = [], highs: number[] = [];
  // Two candles on either side must have closed before a pivot is confirmed.
  for (let i = 2; i < candles.length - 2; i++) {
    const c = candles[i];
    if (c.low < candles[i - 1].low && c.low < candles[i - 2].low && c.low < candles[i + 1].low && c.low < candles[i + 2].low) lows.push(c.low);
    if (c.high > candles[i - 1].high && c.high > candles[i - 2].high && c.high > candles[i + 1].high && c.high > candles[i + 2].high) highs.push(c.high);
  }
  return { lows, highs };
}
function result(direction: ReversalDirection, stage: ReversalStage, score: number,
  dailyBias: ReversalWatchResult["dailyBias"], evidence: string[], warnings: string[] = []): ReversalWatchResult {
  return { direction, stage, score, dailyBias, evidence, warnings, tradeEligible: false };
}
/**
 * Symmetric stages:
 * REVERSAL_WATCH: oversold/overbought reset followed by directional 4H K/D momentum turn.
 * EARLY_BOUNCE: additionally reclaims a rising/falling 4H EMA8.
 * STRUCTURE_CONFIRMATION: higher-low + swing-high break (LONG), or lower-high + swing-low break (SHORT).
 * DAILY_TREND_CONFIRMED: completed daily EMA8/21 agrees with the reversal direction.
 *
 * Stage is an observation/diagnostic, not a calibrated probability or entry signal.
 */
export function evaluateDirectionalReversalWatch(input: ReversalWatchInput, direction: ReversalDirection): ReversalWatchResult {
  const { fourHour, daily, stochK, stochD } = input;
  const warnings: string[] = [];
  if (fourHour.length < 30 || daily.length < 22 || stochK.length < 3 || stochD.length < 2) {
    return result(direction, "NO_SETUP", 0, "UNAVAILABLE", [], ["Insufficient closed-candle or indicator history"]);
  }
  const valid = [...fourHour, ...daily].every(c =>
    [c.open, c.high, c.low, c.close, c.volume, c.timestamp].every(Number.isFinite) &&
    c.high >= c.low && c.close > 0 && c.volume >= 0
  );
  if (!valid || [...stochK, ...stochD].some(v => !Number.isFinite(v) || v < 0 || v > 100)) {
    return result(direction, "NO_SETUP", 0, "UNAVAILABLE", [], ["Invalid candle or Stoch RSI input"]);
  }
  const dailyCloses = daily.map(c => c.close);
  const daily8 = ema(dailyCloses, 8), daily21 = ema(dailyCloses, 21);
  if (!daily8.length || !daily21.length) return result(direction, "NO_SETUP", 0, "UNAVAILABLE", [], ["Daily EMA history unavailable"]);
  const dailyBias = daily8.at(-1)! > daily21.at(-1)! ? "BULLISH" : "BEARISH";
  const evidence: string[] = [];
  let score = 0;
  const recentK = stochK.slice(-6, -1);
  const resetRecently = direction === "LONG" ? recentK.some(k => k <= 20) : recentK.some(k => k >= 80);
  const kNow = stochK.at(-1)!, kPrev = stochK.at(-2)!, dNow = stochD.at(-1)!;
  const momentumTurn = direction === "LONG"
    ? resetRecently && kNow > kPrev && kNow > dNow
    : resetRecently && kNow < kPrev && kNow < dNow;
  if (!momentumTurn) {
    warnings.push(!resetRecently
      ? direction === "LONG" ? "No recent 4H Stoch RSI oversold reset" : "No recent 4H Stoch RSI overbought reset"
      : direction === "LONG" ? "Stoch RSI has not turned upward with K above D" : "Stoch RSI has not turned downward with K below D");
    return result(direction, "NO_SETUP", 0, dailyBias, evidence, warnings);
  }
  score += 30;
  evidence.push(direction === "LONG"
    ? "4H Stoch RSI turned upward after a recent K ≤ 20 reset"
    : "4H Stoch RSI turned downward after a recent K ≥ 80 reset");

  const fourHourCloses = fourHour.map(c => c.close), ema8 = ema(fourHourCloses, 8);
  const close = fourHour.at(-1)!.close, emaNow = ema8.at(-1)!, emaPrev = ema8.at(-2)!;
  const reclaimedEma = direction === "LONG" ? close > emaNow && emaNow > emaPrev : close < emaNow && emaNow < emaPrev;
  if (!reclaimedEma) {
    warnings.push(direction === "LONG" ? "Price has not reclaimed a rising 4H EMA8" : "Price has not lost a falling 4H EMA8");
    return result(direction, "REVERSAL_WATCH", score, dailyBias, evidence, warnings);
  }
  score += 25;
  evidence.push(direction === "LONG" ? "4H close reclaimed a rising EMA8" : "4H close fell below a declining EMA8");

  const { lows, highs } = confirmedPivots(fourHour);
  const structure = direction === "LONG"
    ? lows.length >= 2 && highs.length >= 1 && lows.at(-1)! > lows.at(-2)! && close > highs.at(-1)!
    : highs.length >= 2 && lows.length >= 1 && highs.at(-1)! < highs.at(-2)! && close < lows.at(-1)!;
  if (direction === "LONG") {
    if (lows.length >= 2 && lows.at(-1)! > lows.at(-2)!) {
      score += 20; evidence.push("Latest confirmed 4H swing low is higher than the previous swing low");
    } else warnings.push("No confirmed 4H higher low yet");
    if (highs.length && close > highs.at(-1)!) {
      score += 25; evidence.push("4H close broke above the latest confirmed swing high");
    } else warnings.push("No confirmed 4H swing-high break yet");
  } else {
    if (highs.length >= 2 && highs.at(-1)! < highs.at(-2)!) {
      score += 20; evidence.push("Latest confirmed 4H swing high is lower than the previous swing high");
    } else warnings.push("No confirmed 4H lower high yet");
    if (lows.length && close < lows.at(-1)!) {
      score += 25; evidence.push("4H close broke below the latest confirmed swing low");
    } else warnings.push("No confirmed 4H swing-low break yet");
  }
  if (!structure) return result(direction, "EARLY_BOUNCE", score, dailyBias, evidence, warnings);
  if ((direction === "LONG" && dailyBias === "BULLISH") || (direction === "SHORT" && dailyBias === "BEARISH")) {
    return result(direction, "DAILY_TREND_CONFIRMED", 100, dailyBias,
      [...evidence, "Completed daily EMA8/21 agrees with the reversal direction"], warnings);
  }
  return result(direction, "STRUCTURE_CONFIRMATION", score, dailyBias, evidence, warnings);
}
/** Backwards-compatible bullish convenience wrapper. */
export function evaluateBullishReversalWatch(input: ReversalWatchInput): ReversalWatchResult {
  return evaluateDirectionalReversalWatch(input, "LONG");
}
/** Bearish counterpart to the bullish reversal watch. */
export function evaluateBearishReversalWatch(input: ReversalWatchInput): ReversalWatchResult {
  return evaluateDirectionalReversalWatch(input, "SHORT");
}
