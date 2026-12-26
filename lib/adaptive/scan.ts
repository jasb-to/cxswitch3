import { fetchAdaptiveCandleSnapshots } from "./market-data";
import type { Candle } from "../kraken";
import { evaluateAdaptiveStrategies } from "./evaluate";
import { assessStrategyCandidates } from "./selector";
import type { StrategyPerformance } from "./types";

export interface AdaptiveScanInput {
  symbols: readonly string[];
  timeframe?: string;
  now?: number;
  /** Optional matured, regime-specific paper outcome aggregates. */
  performanceRows?: readonly StrategyPerformance[];
}

export interface AdaptiveScanResult {
  scannedAt: number;
  timeframe: string;
  symbols: Array<{
    symbol: string;
    marketStatus: "READY" | "INSUFFICIENT_HISTORY" | "UNAVAILABLE";
    latestClosedCandleAt: number | null;
    regime?: string;
    candidateCount: number;
    assessments: ReturnType<typeof assessStrategyCandidates>;
    /** Recent closed bars retained only for paper outcome resolution. */
    lifecycleCandles: Candle[];
    reason?: string;
  }>;
  totalCandidates: number;
  advisoryEligible: number;
}

/**
 * Runs the isolated research scan end-to-end: public closed OHLCV -> regime ->
 * independent strategy candidates -> paper/advisory assessment. It does not
 * persist, dispatch notifications, touch V29 state, or execute trades.
 */
export async function runAdaptiveScan(input: AdaptiveScanInput): Promise<AdaptiveScanResult> {
  const timeframe = input.timeframe ?? "4H";
  const now = input.now ?? Date.now();
  const snapshots = await fetchAdaptiveCandleSnapshots(input.symbols, timeframe, { now });
  const performanceRows = input.performanceRows ?? [];
  const symbols = snapshots.map(snapshot => {
    if (snapshot.status !== "READY") {
      return {
        symbol: snapshot.symbol,
        marketStatus: snapshot.status,
        latestClosedCandleAt: snapshot.latestClosedCandleAt,
        candidateCount: 0,
        assessments: [],
        lifecycleCandles: [],
        reason: snapshot.reason,
      };
    }
    const evaluation = evaluateAdaptiveStrategies({
      symbol: snapshot.symbol,
      timeframe,
      candles: snapshot.candles,
      now,
    });
    const assessments = assessStrategyCandidates(evaluation.candidates, performanceRows);
    return {
      symbol: snapshot.symbol,
      marketStatus: snapshot.status,
      latestClosedCandleAt: evaluation.latestClosedCandleAt,
      regime: evaluation.regime.regime,
      candidateCount: assessments.length,
      assessments,
      lifecycleCandles: snapshot.candles.slice(-32),
      reason: evaluation.skippedReason,
    };
  });
  const allAssessments = symbols.flatMap(item => item.assessments);
  return {
    scannedAt: now,
    timeframe,
    symbols,
    totalCandidates: allAssessments.length,
    advisoryEligible: allAssessments.filter(item => item.deliveryMode === "ADVISORY_ELIGIBLE").length,
  };
}
