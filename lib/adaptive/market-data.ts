import { getCandles, krakenPairFormat } from "../kraken";
import type { Candle } from "../kraken";

const INTERVAL_MINUTES: Record<string, number> = {
  "15M": 15,
  "1H": 60,
  "4H": 240,
  "1D": 1440,
};

export interface AdaptiveCandleSnapshot {
  symbol: string;
  pair: string;
  timeframe: string;
  intervalMinutes: number;
  fetchedAt: number;
  latestClosedCandleAt: number | null;
  candles: Candle[];
  status: "READY" | "INSUFFICIENT_HISTORY" | "UNAVAILABLE";
  reason?: string;
}

/**
 * Read-only Kraken public OHLCV adapter. getCandles already removes Kraken's
 * in-progress final bar; this adapter independently checks the close boundary
 * and never requests ticker, private account or order endpoints.
 */
export async function fetchAdaptiveCandleSnapshots(
  symbols: readonly string[],
  timeframe: string,
  options: { now?: number; maxCandles?: number } = {},
): Promise<AdaptiveCandleSnapshot[]> {
  const intervalMinutes = INTERVAL_MINUTES[timeframe.toUpperCase()];
  if (!intervalMinutes) throw new Error(`Unsupported adaptive timeframe: ${timeframe}`);
  const now = options.now ?? Date.now();
  const intervalMs = intervalMinutes * 60 * 1000;
  const maxCandles = Math.max(60, Math.min(720, Math.trunc(options.maxCandles ?? 240)));
  const snapshots: AdaptiveCandleSnapshot[] = [];

  // Sequential requests preserve the existing Kraken public-API pacing.
  for (const rawSymbol of [...new Set(symbols.map(s => s.trim().toUpperCase()).filter(Boolean))]) {
    const pair = krakenPairFormat(`${rawSymbol}/USD`);
    try {
      const fetched = await getCandles(pair, intervalMinutes);
      const candles = fetched
        .filter(c => Number.isFinite(c.timestamp) && c.timestamp + intervalMs <= now)
        .sort((a, b) => a.timestamp - b.timestamp)
        .slice(-maxCandles);
      const latest = candles.at(-1);
      const status = candles.length >= 60 ? "READY" : "INSUFFICIENT_HISTORY";
      snapshots.push({
        symbol: rawSymbol,
        pair,
        timeframe: timeframe.toUpperCase(),
        intervalMinutes,
        fetchedAt: now,
        latestClosedCandleAt: latest?.timestamp ?? null,
        candles,
        status,
        ...(status === "READY" ? {} : { reason: `Only ${candles.length} closed candles available; 60 required.` }),
      });
    } catch (error) {
      snapshots.push({
        symbol: rawSymbol,
        pair,
        timeframe: timeframe.toUpperCase(),
        intervalMinutes,
        fetchedAt: now,
        latestClosedCandleAt: null,
        candles: [],
        status: "UNAVAILABLE",
        reason: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return snapshots;
}
