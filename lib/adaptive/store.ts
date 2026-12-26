import { Redis } from "../supabase-kv";
import type { Candle } from "../kraken";
import { runAdaptiveScan } from "./scan";
import type { AdaptiveScanInput, AdaptiveScanResult } from "./scan";
import type { StrategyAssessment, StrategyPerformance } from "./types";

const PREFIX = "cxswitch:adaptive:v1";
const RUN_TTL_SECONDS = 30 * 24 * 60 * 60;
const CANDIDATE_TTL_SECONDS = 90 * 24 * 60 * 60;
const CANDIDATE_INDEX_KEY = `${PREFIX}:candidate-index`;
const PERFORMANCE_KEY = `${PREFIX}:performance:v1`;
const MAX_PAPER_BARS = 30;

export type PaperCandidateStatus = "PAPER_OPEN" | "PAPER_WIN" | "PAPER_LOSS" | "PAPER_EXPIRED";

export interface StoredPaperCandidate {
  schemaVersion: 1;
  status: PaperCandidateStatus;
  firstDetectedAt: number;
  lastSeenAt: number;
  entryCandleAt: number;
  lastEvaluatedCandleAt: number;
  barsObserved: number;
  closedAt: number | null;
  exitPrice: number | null;
  outcomeR: number | null;
  resolutionReason: "STOP" | "TARGET" | "TIME_EXPIRY" | null;
  assessment: StrategyAssessment;
}

export interface PaperPerformanceSummary {
  open: number;
  wins: number;
  losses: number;
  expired: number;
  matured: number;
  winRate: number | null;
  averageR: number | null;
  profitFactor: number | null;
  performanceRows: StrategyPerformance[];
}

export interface PersistedAdaptiveScan {
  result: AdaptiveScanResult;
  runKey: string;
  candidatesInserted: number;
  outcomesUpdated: number;
  paperSummary: PaperPerformanceSummary;
}

type IndexedPaperOutcome = StoredPaperCandidate & { id: string };

function riskOf(record: StoredPaperCandidate): number {
  const candidate = record.assessment.candidate;
  return candidate.entry != null && candidate.stop != null
    ? Math.abs(candidate.entry - candidate.stop)
    : 0;
}

function signedR(record: StoredPaperCandidate, exitPrice: number): number {
  const candidate = record.assessment.candidate;
  const risk = riskOf(record);
  if (!risk || candidate.entry == null) return 0;
  return candidate.direction === "LONG"
    ? (exitPrice - candidate.entry) / risk
    : (candidate.entry - exitPrice) / risk;
}

/**
 * Isolated adaptive KV namespace. The store never reads or writes V29 keys,
 * trade records, alerts, or exchange state.
 */
export class AdaptiveStore {
  private readonly redis = new Redis();

  private async readIndex(): Promise<string[]> {
    return (await this.redis.get<string[]>(CANDIDATE_INDEX_KEY)) ?? [];
  }

  private async readIndexedOutcomes(): Promise<IndexedPaperOutcome[]> {
    const ids = await this.readIndex();
    const rows: IndexedPaperOutcome[] = [];
    for (const id of ids) {
      const record = await this.redis.get<StoredPaperCandidate>(`${PREFIX}:candidates:${id}`);
      if (record) rows.push({ ...record, id });
    }
    return rows;
  }

  private async resolveOpenCandidates(result: AdaptiveScanResult): Promise<number> {
    const bySymbol = new Map(result.symbols.map(item => [item.symbol, item.lifecycleCandles]));
    const ids = await this.readIndex();
    let updated = 0;

    for (const id of ids) {
      const key = `${PREFIX}:candidates:${id}`;
      const record = await this.redis.get<StoredPaperCandidate>(key);
      if (!record || record.status !== "PAPER_OPEN") continue;
      const candidate = record.assessment.candidate;
      const candles = bySymbol.get(candidate.symbol) ?? [];
      if (!candles.length || candidate.entry == null || candidate.stop == null || candidate.target == null) continue;

      let next: StoredPaperCandidate = { ...record, lastSeenAt: result.scannedAt };
      for (const candle of candles) {
        if (candle.timestamp <= next.lastEvaluatedCandleAt) continue;
        // Candidate entry is the signal candle close. Outcome monitoring starts
        // on the next closed candle, never on the candle that generated the setup.
        if (candle.timestamp <= next.entryCandleAt) continue;

        next = {
          ...next,
          lastEvaluatedCandleAt: candle.timestamp,
          barsObserved: next.barsObserved + 1,
        };

        const stopHit = candidate.direction === "LONG"
          ? candle.low <= candidate.stop
          : candle.high >= candidate.stop;
        const targetHit = candidate.direction === "LONG"
          ? candle.high >= candidate.target
          : candle.low <= candidate.target;

        // If both boundaries trade inside one OHLC bar, assume the adverse
        // stop happened first. OHLC data cannot establish intrabar ordering.
        if (stopHit) {
          next = {
            ...next,
            status: "PAPER_LOSS",
            closedAt: candle.timestamp,
            exitPrice: candidate.stop,
            outcomeR: -1,
            resolutionReason: "STOP",
          };
          break;
        }
        if (targetHit) {
          next = {
            ...next,
            status: "PAPER_WIN",
            closedAt: candle.timestamp,
            exitPrice: candidate.target,
            outcomeR: signedR(next, candidate.target),
            resolutionReason: "TARGET",
          };
          break;
        }
        if (next.barsObserved >= MAX_PAPER_BARS) {
          next = {
            ...next,
            status: "PAPER_EXPIRED",
            closedAt: candle.timestamp,
            exitPrice: candle.close,
            outcomeR: signedR(next, candle.close),
            resolutionReason: "TIME_EXPIRY",
          };
          break;
        }
      }

      if (next.lastEvaluatedCandleAt !== record.lastEvaluatedCandleAt ||
          next.status !== record.status || next.lastSeenAt !== record.lastSeenAt) {
        await this.redis.set(key, next, { ex: CANDIDATE_TTL_SECONDS });
        updated++;
      }
    }
    return updated;
  }

  private async buildPerformanceRows(): Promise<StrategyPerformance[]> {
    const rows = (await this.readIndexedOutcomes())
      .filter(item => item.outcomeR !== null && item.closedAt !== null)
      .sort((a, b) => (a.closedAt ?? 0) - (b.closedAt ?? 0));
    const groups = new Map<string, IndexedPaperOutcome[]>();

    for (const item of rows) {
      const candidate = item.assessment.candidate;
      for (const regime of [candidate.regime, "ALL"] as const) {
        const key = `${candidate.strategyId}:${regime}`;
        const group = groups.get(key) ?? [];
        group.push(item);
        groups.set(key, group);
      }
    }

    const performance: StrategyPerformance[] = [];
    for (const [key, group] of groups) {
      const [strategyId, regime] = key.split(":") as [string, StrategyPerformance["regime"]];
      const outcomes = group.map(item => item.outcomeR ?? 0);
      const wins = outcomes.filter(value => value > 0);
      const losses = outcomes.filter(value => value < 0);
      const grossProfit = wins.reduce((sum, value) => sum + value, 0);
      const grossLoss = Math.abs(losses.reduce((sum, value) => sum + value, 0));
      let equity = 0;
      let peak = 0;
      let maxDrawdownR = 0;
      for (const value of outcomes) {
        equity += value;
        peak = Math.max(peak, equity);
        maxDrawdownR = Math.max(maxDrawdownR, peak - equity);
      }
      performance.push({
        strategyId,
        regime,
        sampleSize: group.length,
        validationStatus: "UNVALIDATED",
        wins: wins.length,
        averageR: outcomes.reduce((sum, value) => sum + value, 0) / outcomes.length,
        profitFactor: grossLoss > 0 ? grossProfit / grossLoss : grossProfit > 0 ? null : 0,
        maxDrawdownR,
        updatedAt: Date.now(),
      });
    }
    return performance;
  }

  async getPerformanceRows(): Promise<StrategyPerformance[]> {
    return (await this.redis.get<StrategyPerformance[]>(PERFORMANCE_KEY)) ?? [];
  }

  async getPaperSummary(): Promise<PaperPerformanceSummary> {
    const rows = await this.readIndexedOutcomes();
    const open = rows.filter(item => item.status === "PAPER_OPEN").length;
    const wins = rows.filter(item => item.status === "PAPER_WIN").length;
    const losses = rows.filter(item => item.status === "PAPER_LOSS").length;
    const expired = rows.filter(item => item.status === "PAPER_EXPIRED").length;
    const matured = rows.filter(item => item.outcomeR !== null);
    const values = matured.map(item => item.outcomeR ?? 0);
    const positive = values.filter(value => value > 0).reduce((sum, value) => sum + value, 0);
    const negative = Math.abs(values.filter(value => value < 0).reduce((sum, value) => sum + value, 0));
    return {
      open, wins, losses, expired, matured: matured.length,
      winRate: matured.length ? (wins + matured.filter(item => item.status === "PAPER_EXPIRED" && (item.outcomeR ?? 0) > 0).length) / matured.length : null,
      averageR: matured.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null,
      profitFactor: negative > 0 ? positive / negative : positive > 0 ? null : 0,
      performanceRows: await this.getPerformanceRows(),
    };
  }

  async saveScan(result: AdaptiveScanResult): Promise<PersistedAdaptiveScan> {
    const runKey = `${PREFIX}:runs:${result.scannedAt}`;
    let candidatesInserted = 0;
    let ids = await this.readIndex();

    const outcomesUpdated = await this.resolveOpenCandidates(result);

    for (const symbol of result.symbols) {
      for (const assessment of symbol.assessments) {
        const candidate = assessment.candidate;
        const key = `${PREFIX}:candidates:${candidate.id}`;
        const record: StoredPaperCandidate = {
          schemaVersion: 1,
          status: "PAPER_OPEN",
          firstDetectedAt: candidate.detectedAt,
          lastSeenAt: result.scannedAt,
          entryCandleAt: candidate.entryCandleAt,
          lastEvaluatedCandleAt: candidate.entryCandleAt,
          barsObserved: 0,
          closedAt: null,
          exitPrice: null,
          outcomeR: null,
          resolutionReason: null,
          assessment,
        };
        // NX makes repeated scans of the same symbol/timeframe/candle idempotent.
        const inserted = await this.redis.set(key, record, {
          nx: true,
          ex: CANDIDATE_TTL_SECONDS,
        });
        if (inserted === "OK") {
          candidatesInserted++;
          ids.push(candidate.id);
        }
      }
    }

    ids = [...new Set(ids)];
    await this.redis.set(CANDIDATE_INDEX_KEY, ids, { ex: CANDIDATE_TTL_SECONDS });
    const performanceRows = await this.buildPerformanceRows();
    await this.redis.set(PERFORMANCE_KEY, performanceRows, { ex: CANDIDATE_TTL_SECONDS });
    await this.redis.set(runKey, result, { ex: RUN_TTL_SECONDS });
    await this.redis.set(`${PREFIX}:latest`, {
      scannedAt: result.scannedAt,
      runKey,
      totalCandidates: result.totalCandidates,
      advisoryEligible: result.advisoryEligible,
    }, { ex: RUN_TTL_SECONDS });

    const paperSummary = await this.getPaperSummary();
    return { result, runKey, candidatesInserted, outcomesUpdated, paperSummary };
  }

  async getLatestScanPointer(): Promise<{
    scannedAt: number;
    runKey: string;
    totalCandidates: number;
    advisoryEligible: number;
  } | null> {
    return this.redis.get<{ scannedAt: number; runKey: string; totalCandidates: number; advisoryEligible: number }>(`${PREFIX}:latest`);
  }

  async getScan(runKey: string): Promise<AdaptiveScanResult | null> {
    if (!runKey.startsWith(`${PREFIX}:runs:`)) throw new Error("Invalid adaptive scan key.");
    return this.redis.get<AdaptiveScanResult>(runKey);
  }

  async getPaperCandidate(candidateId: string): Promise<StoredPaperCandidate | null> {
    if (!candidateId || candidateId.split(":").length !== 5 || candidateId.includes("/")) {
      throw new Error("Invalid adaptive candidate ID.");
    }
    return this.redis.get<StoredPaperCandidate>(`${PREFIX}:candidates:${candidateId}`);
  }
}

/** Pulls previous paper results into the next independent scan. */
export async function runAndPersistAdaptiveScan(input: AdaptiveScanInput): Promise<PersistedAdaptiveScan> {
  const store = new AdaptiveStore();
  const performanceRows = input.performanceRows ?? await store.getPerformanceRows();
  const result = await runAdaptiveScan({ ...input, performanceRows });
  return store.saveScan(result);
}
