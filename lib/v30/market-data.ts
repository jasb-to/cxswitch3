import type { Candle } from "../kraken";
import type { AuctionCandle } from "./auction";
import type { V30MarketSnapshot } from "./engine";

const API = "https://data-api.binance.vision/api/v3/klines";
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const PAGE_LIMIT = 1000;
const DEFAULT_LOOKBACK_DAYS = 120;
const MAX_PAGES = 4;
let lastRequestAt = 0;
let requestQueue: Promise<void> = Promise.resolve();

export interface V30MarketDataResult {
  symbol: string;
  status: "READY" | "INSUFFICIENT_HISTORY" | "UNAVAILABLE" | "STALE";
  snapshot: V30MarketSnapshot | null;
  latestClosed1hAt: number | null;
  latestClosed4hAt: number | null;
  latestClosed1dAt: number | null;
  reason?: string;
}

interface BinanceKline extends AuctionCandle {}

async function requestSlot() {
  let release!: () => void;
  const previous = requestQueue;
  requestQueue = new Promise<void>(resolve => { release = resolve; });
  await previous;
  try {
    const wait = Math.max(0, 200 - (Date.now() - lastRequestAt));
    if (wait) await new Promise(resolve => setTimeout(resolve, wait));
    lastRequestAt = Date.now();
  } finally {
    release();
  }
}

async function fetchHourly(symbol: string, now: number, lookbackDays: number): Promise<BinanceKline[]> {
  const exchangeSymbol = `${symbol.toUpperCase()}USDT`;
  let cursor = Math.floor((now - lookbackDays * DAY) / HOUR) * HOUR;
  const byTimestamp = new Map<number, BinanceKline>();

  for (let page = 0; page < MAX_PAGES; page++) {
    await requestSlot();
    const url = new URL(API);
    url.searchParams.set("symbol", exchangeSymbol);
    url.searchParams.set("interval", "1h");
    url.searchParams.set("startTime", String(cursor));
    url.searchParams.set("endTime", String(now));
    url.searchParams.set("limit", String(PAGE_LIMIT));

    let response: Response | null = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      response = await fetch(url, { signal: AbortSignal.timeout(15_000) });
      if (response.ok || (response.status !== 429 && response.status < 500)) break;
      if (attempt < 2) await new Promise(resolve => setTimeout(resolve, 500 * (attempt + 1)));
    }
    if (!response?.ok) {
      const detail = response ? (await response.text()).slice(0, 180) : "No response";
      throw new Error(`Binance ${exchangeSymbol} request failed: ${response?.status ?? "network"} ${detail}`);
    }

    const rows: unknown = await response.json();
    if (!Array.isArray(rows)) throw new Error(`Invalid Binance kline payload for ${exchangeSymbol}`);
    if (!rows.length) break;
    let lastOpen = cursor - HOUR;
    for (const raw of rows) {
      if (!Array.isArray(raw) || raw.length < 10) continue;
      const timestamp = Number(raw[0]);
      const closeTime = Number(raw[6]);
      const open = Number(raw[1]), high = Number(raw[2]), low = Number(raw[3]);
      const close = Number(raw[4]), volume = Number(raw[5]), takerBuyVolume = Number(raw[9]);
      if (![timestamp, closeTime, open, high, low, close, volume, takerBuyVolume].every(Number.isFinite)) continue;
      if (closeTime >= now || timestamp + HOUR > now) continue;
      if (!(low > 0 && high >= Math.max(open, close) && low <= Math.min(open, close) && volume >= 0)) continue;
      lastOpen = Math.max(lastOpen, timestamp);
      byTimestamp.set(timestamp, { timestamp, open, high, low, close, volume, takerBuyVolume });
    }
    if (rows.length < PAGE_LIMIT || lastOpen < cursor) break;
    const next = lastOpen + HOUR;
    if (next <= cursor || next >= now) break;
    cursor = next;
  }
  return [...byTimestamp.values()].sort((a, b) => a.timestamp - b.timestamp);
}

function longestContinuousRun(bars: readonly BinanceKline[]): BinanceKline[] {
  if (!bars.length) return [];
  let bestStart = 0, bestEnd = 1, runStart = 0;
  for (let i = 1; i <= bars.length; i++) {
    if (i < bars.length && bars[i].timestamp - bars[i - 1].timestamp === HOUR) continue;
    if (i - runStart > bestEnd - bestStart) { bestStart = runStart; bestEnd = i; }
    runStart = i;
  }
  return bars.slice(bestStart, bestEnd);
}

function aggregate(hourly: readonly BinanceKline[], bucketHours: number): Array<Candle & { takerBuyVolume?: number }> {
  const bucketMs = bucketHours * HOUR;
  const groups = new Map<number, BinanceKline[]>();
  for (const candle of hourly) {
    const timestamp = Math.floor(candle.timestamp / bucketMs) * bucketMs;
    const group = groups.get(timestamp) ?? [];
    group.push(candle);
    groups.set(timestamp, group);
  }
  return [...groups.entries()].sort((a, b) => a[0] - b[0]).flatMap(([timestamp, bars]) => {
    bars.sort((a, b) => a.timestamp - b.timestamp);
    if (bars.length !== bucketHours || bars[0].timestamp !== timestamp ||
      bars.at(-1)!.timestamp !== timestamp + (bucketHours - 1) * HOUR) return [];
    return [{
      timestamp, open: bars[0].open, high: Math.max(...bars.map(c => c.high)),
      low: Math.min(...bars.map(c => c.low)), close: bars.at(-1)!.close,
      volume: bars.reduce((sum, c) => sum + c.volume, 0),
      takerBuyVolume: bars.reduce((sum, c) => sum + (c.takerBuyVolume ?? 0), 0),
    }];
  });
}

/** Fetch one venue's public, closed 1H klines and aggregate aligned 4H/1D candles. */
export async function fetchV30MarketData(
  symbol: string,
  options: { now?: number; lookbackDays?: number } = {},
): Promise<V30MarketDataResult> {
  const now = options.now ?? Date.now();
  const lookbackDays = options.lookbackDays ?? DEFAULT_LOOKBACK_DAYS;
  if (!symbol.trim() || !Number.isFinite(now) || !Number.isInteger(lookbackDays) || lookbackDays < 60 || lookbackDays > 120) {
    throw new Error("V30 market data requires a symbol and a 60–120 day lookback.");
  }
  try {
    const hourly = longestContinuousRun(await fetchHourly(symbol, now, lookbackDays));
    const fourHour = aggregate(hourly, 4);
    const daily = aggregate(hourly, 24);
    const latest1h = hourly.at(-1)?.timestamp ?? null;
    const latest4h = fourHour.at(-1)?.timestamp ?? null;
    const latest1d = daily.at(-1)?.timestamp ?? null;
    if (latest1h == null || latest4h == null || latest1d == null) {
      return { symbol, status: "INSUFFICIENT_HISTORY", snapshot: null, latestClosed1hAt: latest1h, latestClosed4hAt: latest4h, latestClosed1dAt: latest1d, reason: "No complete aligned hourly, 4H and daily candle history." };
    }
    if (now - (latest1h + HOUR) > 2 * HOUR) {
      return { symbol, status: "STALE", snapshot: null, latestClosed1hAt: latest1h, latestClosed4hAt: latest4h, latestClosed1dAt: latest1d, reason: "Latest closed hourly candle is more than two hours old." };
    }
    if (hourly.length < 60 * 24 || fourHour.length < 50 || daily.length < 50) {
      return { symbol, status: "INSUFFICIENT_HISTORY", snapshot: null, latestClosed1hAt: latest1h, latestClosed4hAt: latest4h, latestClosed1dAt: latest1d, reason: "Need at least 60 continuous days and 50 completed daily candles." };
    }
    const snapshot: V30MarketSnapshot = {
      symbol: symbol.toUpperCase(), candles1d: daily, candles4h: fourHour, candles1h: hourly,
    };
    return { symbol, status: "READY", snapshot, latestClosed1hAt: latest1h, latestClosed4hAt: latest4h, latestClosed1dAt: latest1d };
  } catch (error) {
    return {
      symbol, status: "UNAVAILABLE", snapshot: null,
      latestClosed1hAt: null, latestClosed4hAt: null, latestClosed1dAt: null,
      reason: error instanceof Error ? error.message : String(error),
    };
  }
}

export async function fetchV30Markets(
  symbols: readonly string[],
  options: { now?: number; lookbackDays?: number } = {},
): Promise<V30MarketDataResult[]> {
  const unique = [...new Set(symbols.map(s => s.trim().toUpperCase()).filter(Boolean))];
  const results: V30MarketDataResult[] = [];
  for (const symbol of unique) results.push(await fetchV30MarketData(symbol, options));
  return results;
}
