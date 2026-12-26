import type { Candle } from "../kraken";
import type { Direction } from "./types";

export interface V30Candidate {
  id: string; strategyId: "v30-auction-intelligence"; symbol: string; timeframe: "4H"; direction: Direction;
  regime: "UNKNOWN"; setupDetected: true; confirmationDetected: true;
  entry: number; stop: number; target: number; rewardRisk: 1.5; evidence: string[];
  detectedAt: number; entryCandleAt: number;
}

const HOUR = 60 * 60 * 1000;
const FOUR_HOURS = 4 * HOUR;
const DAY = 24 * HOUR;

export interface AuctionCandle extends Candle { takerBuyVolume?: number; }

export interface AuctionContext {
  marketState: "BALANCED" | "OUT_OF_BALANCE" | "UNKNOWN";
  dailyBias: Direction | null;
  poc: number | null;
  vah: number | null;
  val: number | null;
  lowVolumeNodes: number[];
  pressure: number | null;
  pressureLabel: "BUYERS" | "SELLERS" | "NEUTRAL" | "UNAVAILABLE";
  pressureSource: "TAKER_BUY_VOLUME" | "CANDLE_CLOSE_LOCATION_PROXY" | "UNAVAILABLE";
  volumeRatio: number | null;
  bullishAbsorptionProxy: boolean;
  bearishAbsorptionProxy: boolean;
  longConfirmed: boolean;
  shortConfirmed: boolean;
  evidence: string[];
  signalAt: number;
}

const mean = (values: number[]) => values.length ? values.reduce((a, b) => a + b, 0) / values.length : 0;
const ema = (values: number[], period: number) => {
  if (!values.length) return [];
  const alpha = 2 / (period + 1);
  const result = [values[0]];
  for (let i = 1; i < values.length; i++) result.push(values[i] * alpha + result[i - 1] * (1 - alpha));
  return result;
};
const finite = (value: number) => Number.isFinite(value);

function dailyDirection(candles: readonly Candle[]): Direction | null {
  if (candles.length < 50) return null;
  const closes = candles.map(c => c.close);
  const fast = ema(closes, 21);
  const slow = ema(closes, 50);
  const last = closes.at(-1)!;
  if (last > fast.at(-1)! && fast.at(-1)! > slow.at(-1)!) return "LONG";
  if (last < fast.at(-1)! && fast.at(-1)! < slow.at(-1)!) return "SHORT";
  return null;
}

function atr(candles: readonly Candle[]): number {
  const ranges = candles.slice(-15).map((c, i, bars) => {
    const previous = i === 0 ? c.close : bars[i - 1].close;
    return Math.max(c.high - c.low, Math.abs(c.high - previous), Math.abs(c.low - previous));
  });
  return mean(ranges.slice(-14));
}

function volumeProfile(candles: readonly Candle[]) {
  if (candles.length < 20) return null;
  const low = Math.min(...candles.map(c => c.low));
  const high = Math.max(...candles.map(c => c.high));
  if (!(high > low)) return null;
  const bins = 32;
  const width = (high - low) / bins;
  const volumes = Array.from({ length: bins }, () => 0);
  for (const candle of candles) {
    // OHLCV has no trade-at-price distribution. Typical-price allocation is a candle-volume proxy.
    const typical = (candle.high + candle.low + candle.close) / 3;
    const index = Math.max(0, Math.min(bins - 1, Math.floor((typical - low) / width)));
    volumes[index] += candle.volume;
  }
  const total = volumes.reduce((sum, value) => sum + value, 0);
  if (!(total > 0)) return null;
  const pocIndex = volumes.indexOf(Math.max(...volumes));
  let left = pocIndex, right = pocIndex, covered = volumes[pocIndex];
  while (covered / total < 0.70 && (left > 0 || right < bins - 1)) {
    const leftVolume = left > 0 ? volumes[left - 1] : -1;
    const rightVolume = right < bins - 1 ? volumes[right + 1] : -1;
    if (rightVolume > leftVolume) { right++; covered += volumes[right]; }
    else if (left > 0) { left--; covered += volumes[left]; }
    else break;
  }
  const center = (index: number) => low + (index + 0.5) * width;
  const average = total / bins;
  const lowVolumeNodes = volumes
    .map((value, index) => ({ value, index }))
    .filter(({ value, index }) => index > 0 && index < bins - 1 &&
      value < average * 0.45 && value < volumes[index - 1] * 0.65 && value < volumes[index + 1] * 0.65)
    .map(({ index }) => center(index));
  return { poc: center(pocIndex), val: low + left * width, vah: low + (right + 1) * width, lowVolumeNodes };
}

function hourlyPressure(candles: readonly AuctionCandle[]) {
  if (candles.length < 3) return null;
  const recent = candles.slice(-3);
  let delta = 0, total = 0;
  for (const candle of recent) {
    const range = Math.max(candle.high - candle.low, Number.EPSILON);
    const closeLocation = ((candle.close - candle.low) / range) * 2 - 1;
    const hasTakerSide = Number.isFinite(candle.takerBuyVolume) &&
      candle.takerBuyVolume! >= 0 && candle.takerBuyVolume! <= candle.volume;
    delta += hasTakerSide ? (2 * candle.takerBuyVolume! - candle.volume) : closeLocation * candle.volume;
    total += candle.volume;
  }
  const baseline = mean(candles.slice(-21, -1).map(c => c.volume));
  const last = candles.at(-1)!;
  const lastRange = Math.max(last.high - last.low, Number.EPSILON);
  const bodyRatio = Math.abs(last.close - last.open) / lastRange;
  const lowerWick = Math.min(last.open, last.close) - last.low;
  const upperWick = last.high - Math.max(last.open, last.close);
  const volumeRatio = baseline > 0 ? last.volume / baseline : 0;
  return {
    pressure: total > 0 ? delta / total : 0,
    pressureSource: recent.every(c => Number.isFinite(c.takerBuyVolume) &&
      c.takerBuyVolume! >= 0 && c.takerBuyVolume! <= c.volume)
      ? "TAKER_BUY_VOLUME" as const : "CANDLE_CLOSE_LOCATION_PROXY" as const,
    volumeRatio,
    bullishAbsorptionProxy: volumeRatio >= 1.5 && bodyRatio <= 0.30 && lowerWick > upperWick * 1.25,
    bearishAbsorptionProxy: volumeRatio >= 1.5 && bodyRatio <= 0.30 && upperWick > lowerWick * 1.25,
  };
}

/**
 * Multi-timeframe auction context. 1D sets bias, prior 4H bars define a
 * candle-volume proxy profile, and completed 1H bars provide a signed-volume
 * pressure proxy. This is NOT exchange trade delta or footprint data.
 */
export function assessAuctionContext(input: {
  symbol: string;
  candles1d: readonly Candle[];
  candles4h: readonly Candle[];
  candles1h: readonly AuctionCandle[];
  signalIndex: number;
}): AuctionContext {
  const signal = input.candles4h[input.signalIndex];
  if (!signal) throw new Error("Auction signal index is outside the 4H series.");
  const signalAt = signal.timestamp + FOUR_HOURS;
  const daily = input.candles1d.filter(c => c.timestamp + DAY <= signalAt);
  const hourly = input.candles1h.filter(c => c.timestamp + HOUR <= signalAt);
  const profileBars = input.candles4h.slice(Math.max(0, input.signalIndex - 47), input.signalIndex);
  const profile = volumeProfile(profileBars);
  const direction = dailyDirection(daily);
  const flow = hourlyPressure(hourly);
  const averageRange = atr(input.candles4h.slice(Math.max(0, input.signalIndex - 14), input.signalIndex + 1));
  const price = signal.close;
  if (!profile || !flow || !direction || daily.length < 50 || !(averageRange > 0)) {
    return {
      marketState: "UNKNOWN", dailyBias: direction, poc: profile?.poc ?? null,
      vah: profile?.vah ?? null, val: profile?.val ?? null,
      lowVolumeNodes: profile?.lowVolumeNodes ?? [], pressure: flow?.pressure ?? null,
      pressureLabel: "UNAVAILABLE", pressureSource: "UNAVAILABLE", volumeRatio: flow?.volumeRatio ?? null,
      bullishAbsorptionProxy: flow?.bullishAbsorptionProxy ?? false,
      bearishAbsorptionProxy: flow?.bearishAbsorptionProxy ?? false,
      longConfirmed: false, shortConfirmed: false,
      evidence: ["Insufficient completed daily, 4H profile or 1H pressure history."], signalAt,
    };
  }

  const near = (level: number) => Math.abs(price - level) <= averageRange * 0.35;
  const aboveValue = price > profile.vah;
  const belowValue = price < profile.val;
  const inValue = price >= profile.val && price <= profile.vah;
  const recent4h = input.candles4h.slice(Math.max(0, input.signalIndex - 20), input.signalIndex + 1);
  const path = recent4h.map(c => c.close);
  const travel = path.slice(1).reduce((sum, value, i) => sum + Math.abs(value - path[i]), 0);
  const efficiency = travel > 0 ? Math.abs(path.at(-1)! - path[0]) / travel : 0;
  const marketState = inValue && efficiency < 0.30 ? "BALANCED" : "OUT_OF_BALANCE";
  const pressureLabel = flow.pressure >= 0.08 ? "BUYERS" : flow.pressure <= -0.08 ? "SELLERS" : "NEUTRAL";
  const longLocation = near(profile.val) || near(profile.poc) || aboveValue;
  const shortLocation = near(profile.vah) || near(profile.poc) || belowValue;
  const longFlow = flow.pressure >= 0.08 || flow.bullishAbsorptionProxy;
  const shortFlow = flow.pressure <= -0.08 || flow.bearishAbsorptionProxy;
  const longConfirmed = direction === "LONG" && longLocation && longFlow;
  const shortConfirmed = direction === "SHORT" && shortLocation && shortFlow;
  const evidence = [
    `Daily bias: ${direction}; 21/50 EMA alignment on completed daily candles.`,
    `Auction state: ${marketState}; POC ${profile.poc.toFixed(4)}, VAH ${profile.vah.toFixed(4)}, VAL ${profile.val.toFixed(4)}.`,
    `1H signed-volume pressure (${flow.pressureSource}): ${(flow.pressure * 100).toFixed(1)}%; classified ${pressureLabel.toLowerCase()}.`,
    `1H volume ${flow.volumeRatio.toFixed(2)}x baseline; absorption proxy ${flow.bullishAbsorptionProxy ? "bullish" : flow.bearishAbsorptionProxy ? "bearish" : "not detected"}.`,
    "Volume profile is estimated from OHLCV typical-price allocation; not true trade-at-price footprint.",
    flow.pressureSource === "TAKER_BUY_VOLUME" ? "Delta uses Binance candle taker-buy volume; it is hourly aggregated aggressor-side volume, not a trade-by-trade footprint." : "Delta falls back to a close-location volume proxy because taker-side volume was unavailable.",
  ];
  return {
    marketState, dailyBias: direction, poc: profile.poc, vah: profile.vah, val: profile.val,
    lowVolumeNodes: profile.lowVolumeNodes, pressure: flow.pressure, pressureLabel, pressureSource: flow.pressureSource,
    volumeRatio: flow.volumeRatio,
    bullishAbsorptionProxy: flow.bullishAbsorptionProxy,
    bearishAbsorptionProxy: flow.bearishAbsorptionProxy,
    longConfirmed, shortConfirmed, evidence, signalAt,
  };
}

export function auctionConfirmsDirection(context: AuctionContext, direction: Direction): boolean {
  return direction === "LONG" ? context.longConfirmed : context.shortConfirmed;
}

export function createAuctionCandidate(input: {
  symbol: string;
  candles4h: readonly Candle[];
  signalIndex: number;
  context: AuctionContext;
}): V30Candidate | null {
  const candle = input.candles4h[input.signalIndex];
  if (!candle) return null;
  const direction: Direction | null = input.context.longConfirmed ? "LONG" :
    input.context.shortConfirmed ? "SHORT" : null;
  if (!direction) return null;
  const atrValue = atr(input.candles4h.slice(Math.max(0, input.signalIndex - 14), input.signalIndex + 1));
  if (!(atrValue > 0) || !finite(atrValue)) return null;
  const entry = candle.close;
  const stop = direction === "LONG" ? entry - atrValue * 1.25 : entry + atrValue * 1.25;
  const target = direction === "LONG" ? entry + atrValue * 1.875 : entry - atrValue * 1.875;
  return {
    id: [ "v30-auction-intelligence", input.symbol, "4H", direction, candle.timestamp ].join(":"),
    strategyId: "v30-auction-intelligence", symbol: input.symbol, timeframe: "4H", direction,
    regime: "UNKNOWN", setupDetected: true, confirmationDetected: true,
    entry, stop, target, rewardRisk: 1.5,
    evidence: input.context.evidence,
    detectedAt: input.context.signalAt, entryCandleAt: candle.timestamp,
  };
}
