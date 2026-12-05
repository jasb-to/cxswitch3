/**
 * Read-only CHoCH research primitives. No production imports or trading actions.
 * A CHoCH is confirmed only on a CLOSED candle, after a confirmed swing pattern.
 */

export function ema(values, period) {
  if (!Array.isArray(values) || values.length === 0 || !Number.isInteger(period) || period < 1) return [];
  const alpha = 2 / (period + 1);
  const out = [values[0]];
  for (let i = 1; i < values.length; i++) out.push(values[i] * alpha + out[i - 1] * (1 - alpha));
  return out;
}

export function rsiSeries(closes, period = 14) {
  const out = Array(closes.length).fill(null);
  if (closes.length <= period) return out;
  let gains = 0, losses = 0;
  for (let i = 1; i <= period; i++) {
    const delta = closes[i] - closes[i - 1];
    if (delta > 0) gains += delta; else losses -= delta;
  }
  let avgGain = gains / period, avgLoss = losses / period;
  out[period] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  for (let i = period + 1; i < closes.length; i++) {
    const delta = closes[i] - closes[i - 1];
    avgGain = (avgGain * (period - 1) + Math.max(delta, 0)) / period;
    avgLoss = (avgLoss * (period - 1) + Math.max(-delta, 0)) / period;
    out[i] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  }
  return out;
}

export function macdHistogram(closes, fast = 12, slow = 26, signal = 9) {
  if (closes.length < slow + signal) return Array(closes.length).fill(null);
  const fastEma = ema(closes, fast), slowEma = ema(closes, slow);
  const macd = closes.map((_, i) => fastEma[i] - slowEma[i]);
  const signalLine = ema(macd, signal);
  return macd.map((v, i) => v - signalLine[i]);
}

export function atrSeries(bars, period = 14) {
  const trs = Array(bars.length).fill(null);
  for (let i = 1; i < bars.length; i++) {
    const c = bars[i], prev = bars[i - 1];
    trs[i] = Math.max(c.high - c.low, Math.abs(c.high - prev.close), Math.abs(c.low - prev.close));
  }
  const out = Array(bars.length).fill(null);
  for (let i = period; i < bars.length; i++) {
    const window = trs.slice(i - period + 1, i + 1);
    if (window.every(Number.isFinite)) out[i] = window.reduce((a, b) => a + b, 0) / period;
  }
  return out;
}

export function isBullishRsiDivergence(previousLow, latestLow, rsi, minimumDelta = 2) {
  if (!previousLow || !latestLow || !(latestLow.price < previousLow.price)) return false;
  const oldRsi = rsi[previousLow.index], newRsi = rsi[latestLow.index];
  return Number.isFinite(oldRsi) && Number.isFinite(newRsi) && newRsi >= oldRsi + minimumDelta;
}

export function isBearishRsiDivergence(previousHigh, latestHigh, rsi, minimumDelta = 2) {
  if (!previousHigh || !latestHigh || !(latestHigh.price > previousHigh.price)) return false;
  const oldRsi = rsi[previousHigh.index], newRsi = rsi[latestHigh.index];
  return Number.isFinite(oldRsi) && Number.isFinite(newRsi) && newRsi <= oldRsi - minimumDelta;
}

/**
 * Tests contraction over the three CLOSED candles immediately before the CHoCH
 * candle. The histogram must still be on the old-trend side of zero.
 */
export function isMacdHistogramContracting(histogram, direction, signalIndex) {
  if (signalIndex < 3) return false;
  const a = histogram[signalIndex - 3], b = histogram[signalIndex - 2], c = histogram[signalIndex - 1];
  if (![a, b, c].every(Number.isFinite)) return false;
  return direction === "LONG"
    ? a < b && b < c && c < 0
    : a > b && b > c && c > 0;
}

function pivotAt(bars, index, left, right) {
  const c = bars[index];
  let isHigh = true, isLow = true;
  for (let j = index - left; j <= index + right; j++) {
    if (j === index) continue;
    if (bars[j].high >= c.high) isHigh = false;
    if (bars[j].low <= c.low) isLow = false;
  }
  return {
    high: isHigh ? { index, confirmedIndex: index + right, price: c.high } : null,
    low: isLow ? { index, confirmedIndex: index + right, price: c.low } : null,
  };
}

/**
 * Detect strict two-sided CHoCH events.
 * LONG: H1 -> L1 -> lower H2 -> lower L2, then a CLOSED close above H2.
 * SHORT: L1 -> H1 -> higher L2 -> higher H2, then a CLOSED close below L2.
 * Pivots are not available until their right-hand confirmation candles close.
 */
export function detectChochEvents(bars, options = {}) {
  const left = options.left ?? 2;
  const right = options.right ?? 2;
  const breakBufferAtr = options.breakBufferAtr ?? 0;
  const minimumRsiDivergence = options.minimumRsiDivergence ?? 2;
  if (!Array.isArray(bars) || bars.length < Math.max(40, left + right + 5)) return [];
  if (!Number.isInteger(left) || !Number.isInteger(right) || left < 1 || right < 1) throw new Error("Pivot left/right must be positive integers");

  const closes = bars.map(c => c.close);
  const rsi = rsiSeries(closes);
  const histogram = macdHistogram(closes);
  const atr = atrSeries(bars);
  const highs = [], lows = [], events = [];
  const emitted = new Set();

  for (let i = left + right; i < bars.length; i++) {
    const pivotIndex = i - right;
    if (pivotIndex >= left) {
      const p = pivotAt(bars, pivotIndex, left, right);
      if (p.high) highs.push(p.high);
      if (p.low) lows.push(p.low);
    }
    if (i < 1 || !(atr[i] > 0)) continue;

    if (highs.length >= 2 && lows.length >= 2) {
      const h1 = highs.at(-2), h2 = highs.at(-1), l1 = lows.at(-2), l2 = lows.at(-1);
      const priorDowntrend = h1.index < l1.index && l1.index < h2.index && h2.index < l2.index
        && h2.price < h1.price && l2.price < l1.price;
      const level = h2.price + breakBufferAtr * atr[i];
      const key = "LONG:" + h1.index + ":" + l1.index + ":" + h2.index + ":" + l2.index;
      let crossedDuringPivotConfirmation = false;
      if (l2.confirmedIndex === i && bars[i].close > level) {
        for (let j = l2.index + 1; j <= i; j++) {
          if (bars[j - 1].close <= level && bars[j].close > level) {
            crossedDuringPivotConfirmation = true;
            break;
          }
        }
      }
      const crossedNow = bars[i - 1].close <= level && bars[i].close > level;
      if (priorDowntrend && !emitted.has(key) && (crossedNow || crossedDuringPivotConfirmation)) {
        emitted.add(key);
        events.push({
          direction: "LONG", index: i, timestamp: bars[i].timestamp, close: bars[i].close,
          brokenLevel: h2.price, priorHigh: h1.price, latestLow: l2.price,
          structureKey: key,
          rsiDivergence: isBullishRsiDivergence(l1, l2, rsi, minimumRsiDivergence),
          macdContraction: isMacdHistogramContracting(histogram, "LONG", i),
          atr: atr[i],
        });
      }

      const priorUptrend = l1.index < h1.index && h1.index < l2.index && l2.index < h2.index
        && l2.price > l1.price && h2.price > h1.price;
      const shortLevel = l2.price - breakBufferAtr * atr[i];
      const shortKey = "SHORT:" + l1.index + ":" + h1.index + ":" + l2.index + ":" + h2.index;
      let bearishCrossDuringPivotConfirmation = false;
      if (h2.confirmedIndex === i && bars[i].close < shortLevel) {
        for (let j = h2.index + 1; j <= i; j++) {
          if (bars[j - 1].close >= shortLevel && bars[j].close < shortLevel) {
            bearishCrossDuringPivotConfirmation = true;
            break;
          }
        }
      }
      const bearishCrossedNow = bars[i - 1].close >= shortLevel && bars[i].close < shortLevel;
      if (priorUptrend && !emitted.has(shortKey) && (bearishCrossedNow || bearishCrossDuringPivotConfirmation)) {
        emitted.add(shortKey);
        events.push({
          direction: "SHORT", index: i, timestamp: bars[i].timestamp, close: bars[i].close,
          brokenLevel: l2.price, priorLow: l1.price, latestHigh: h2.price,
          structureKey: shortKey,
          rsiDivergence: isBearishRsiDivergence(h1, h2, rsi, minimumRsiDivergence),
          macdContraction: isMacdHistogramContracting(histogram, "SHORT", i),
          atr: atr[i],
        });
      }
    }
  }
  return events.sort((a, b) => a.index - b.index);
}

export const CHOCH_VARIANTS = [
  "CHOCH_ONLY",
  "CHOCH_RSI_DIVERGENCE",
  "CHOCH_MACD_CONTRACTION",
  "CHOCH_EITHER_CONFIRMATION",
  "CHOCH_BOTH_CONFIRMATIONS",
];

export function selectVariantEvents(events, variant) {
  switch (variant) {
    case "CHOCH_ONLY": return events;
    case "CHOCH_RSI_DIVERGENCE": return events.filter(e => e.rsiDivergence);
    case "CHOCH_MACD_CONTRACTION": return events.filter(e => e.macdContraction);
    case "CHOCH_EITHER_CONFIRMATION": return events.filter(e => e.rsiDivergence || e.macdContraction);
    case "CHOCH_BOTH_CONFIRMATIONS": return events.filter(e => e.rsiDivergence && e.macdContraction);
    default: throw new Error("Unknown CHoCH variant: " + variant);
  }
}
