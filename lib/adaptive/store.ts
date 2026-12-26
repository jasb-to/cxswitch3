import { Redis } from "../supabase-kv";
import { runAdaptiveScan } from "./scan";
import type { AdaptiveScanInput, AdaptiveScanResult } from "./scan";
import type { StrategyAssessment, StrategyPerformance } from "./types";

const PREFIX = "cxswitch:adaptive:v1";
const RUN_TTL_SECONDS = 30 * 24 * 60 * 60;
const CANDIDATE_TTL_SECONDS = 90 * 24 * 60 * 60;
const OPEN_INDEX_KEY = `${PREFIX}:paper-open-index`;
const OUTCOME_HISTORY_KEY = `${PREFIX}:outcome-history:v1`;
const PERFORMANCE_KEY = `${PREFIX}:performance:v1`;
const MAX_PAPER_BARS = 30;
const MAX_OUTCOME_HISTORY = 5_000;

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

interface OutcomeHistoryEntry {
  candidateId: string;
  strategyId: string;
  regime: StrategyPerformance["regime"];
  outcomeR: number;
  status: "PAPER_WIN" | "PAPER_LOSS" | "PAPER_EXPIRED";
  symbol: string;
  timeframe: string;
  direction: "LONG" | "SHORT";
  exitPrice: number;
  resolutionReason: "STOP" | "TARGET" | "TIME_EXPIRY";
  closedAt: number;
}

type OutcomeHistory = Record<string, OutcomeHistoryEntry>;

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

function riskOf(record: StoredPaperCandidate): number {
  const candidate = record.assessment.candidate;
  return candidate.entry != null && candidate.stop != null ? Math.abs(candidate.entry - candidate.stop) : 0;
}

function signedR(record: StoredPaperCandidate, exitPrice: number): number {
  const candidate = record.assessment.candidate;
  const risk = riskOf(record);
  if (!risk || candidate.entry == null) return 0;
  return candidate.direction === "LONG"
    ? (exitPrice - candidate.entry) / risk
    : (candidate.entry - exitPrice) / risk;
}

function buildPerformanceRows(history: OutcomeHistory): StrategyPerformance[] {
  const groups = new Map<string, OutcomeHistoryEntry[]>();
  for (const outcome of Object.values(history)) {
    for (const regime of [outcome.regime, "ALL"] as const) {
      const key = `${outcome.strategyId}:${regime}`;
      const group = groups.get(key) ?? [];
      group.push(outcome);
      groups.set(key, group);
    }
  }

  const performance: StrategyPerformance[] = [];
  for (const [key, group] of groups) {
    const [strategyId, regime] = key.split(":") as [string, StrategyPerformance["regime"]];
    const outcomes = group.sort((a, b) => a.closedAt - b.closedAt).map(item => item.outcomeR);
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
      sampleSize: outcomes.length,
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

/**
 * Isolated adaptive KV namespace. The store never reads or writes V29 keys,
 * trade records, alerts, or exchange state.
 */
export class AdaptiveStore {
  private readonly redis = new Redis();

  private async readOpenIndex(): Promise<string[]> {
    return (await this.redis.get<string[]>(OPEN_INDEX_KEY)) ?? [];
  }

  private async readOutcomeHistory(): Promise<OutcomeHistory> {
    return (await this.redis.get<OutcomeHistory>(OUTCOME_HISTORY_KEY)) ?? {};
  }

  private async resolveOpenCandidates(result: AdaptiveScanResult): Promise<{
    updates: Array<{ id: string; record: StoredPaperCandidate }>;
    symbolIndexes: Record<string, string[]>;
  }> {
    const updates: Array<{ id: string; record: StoredPaperCandidate }> = [];
    const symbolIndexes: Record<string, string[]> = {};
    const candlesBySymbol = new Map(result.symbols.map(item => [item.symbol, item.lifecycleCandles]));

    for (const symbol of result.symbols) {
      const symbolIndexKey = `${PREFIX}:paper-open:${symbol.symbol}:${result.timeframe}`;
      const ids = (await this.redis.get<string[]>(symbolIndexKey)) ?? [];
      const keep: string[] = [];

      for (const id of ids) {
        const record = await this.redis.get<StoredPaperCandidate>(`${PREFIX}:candidates:${id}`);
        if (!record || record.status !== "PAPER_OPEN") {
          continue;
        }
        const candidate = record.assessment.candidate;
        const candles = candlesBySymbol.get(candidate.symbol) ?? [];
        if (!candles.length || candidate.entry == null || candidate.stop == null || candidate.target == null) {
          keep.push(id);
          continue;
        }

        let next: StoredPaperCandidate = { ...record, lastSeenAt: result.scannedAt };
        for (const candle of candles) {
          if (candle.timestamp <= next.lastEvaluatedCandleAt || candle.timestamp <= next.entryCandleAt) continue;
          next = { ...next, lastEvaluatedCandleAt: candle.timestamp, barsObserved: next.barsObserved + 1 };

          const stopHit = candidate.direction === "LONG" ? candle.low <= candidate.stop : candle.high >= candidate.stop;
          const targetHit = candidate.direction === "LONG" ? candle.high >= candidate.target : candle.low <= candidate.target;

          // If both levels occur inside one OHLC bar, assume the adverse stop first.
          if (stopHit) {
            next = { ...next, status: "PAPER_LOSS", closedAt: candle.timestamp, exitPrice: candidate.stop, outcomeR: -1, resolutionReason: "STOP" };
            break;
          }
          if (targetHit) {
            next = { ...next, status: "PAPER_WIN", closedAt: candle.timestamp, exitPrice: candidate.target, outcomeR: signedR(next, candidate.target), resolutionReason: "TARGET" };
            break;
          }
          if (next.barsObserved >= MAX_PAPER_BARS) {
            next = { ...next, status: "PAPER_EXPIRED", closedAt: candle.timestamp, exitPrice: candle.close, outcomeR: signedR(next, candle.close), resolutionReason: "TIME_EXPIRY" };
            break;
          }
        }

        if (next.lastEvaluatedCandleAt !== record.lastEvaluatedCandleAt || next.status !== record.status) {
          updates.push({ id, record: next });
        }
        if (next.status === "PAPER_OPEN") keep.push(id);
        else { /* terminal candidate is removed from the active symbol index */ }
      }

      symbolIndexes[symbol.symbol] = keep;
    }
    return { updates, symbolIndexes };
  }

  async getOpenPaperCandidates(): Promise<StoredPaperCandidate[]> {
    const ids = await this.readOpenIndex();
    const candidates: StoredPaperCandidate[] = [];
    for (const id of ids) {
      const record = await this.redis.get<StoredPaperCandidate>(`${PREFIX}:candidates:${id}`);
      if (record?.status === "PAPER_OPEN") candidates.push(record);
    }
    return candidates.sort((a, b) => b.firstDetectedAt - a.firstDetectedAt);
  }

  async getRecentPaperOutcomes(limit = 20): Promise<OutcomeHistoryEntry[]> {
    const history = await this.readOutcomeHistory();
    return Object.values(history)
      .sort((a, b) => b.closedAt - a.closedAt)
      .slice(0, Math.max(1, Math.min(50, limit)));
  }

  async getPerformanceRows(): Promise<StrategyPerformance[]> {
    return (await this.redis.get<StrategyPerformance[]>(PERFORMANCE_KEY)) ?? [];
  }

  async getPaperSummary(): Promise<PaperPerformanceSummary> {
    const [openIds, history, performanceRows] = await Promise.all([
      this.readOpenIndex(),
      this.readOutcomeHistory(),
      this.getPerformanceRows(),
    ]);
    const outcomes = Object.values(history);
    const wins = outcomes.filter(item => item.status === "PAPER_WIN").length;
    const losses = outcomes.filter(item => item.status === "PAPER_LOSS").length;
    const expired = outcomes.filter(item => item.status === "PAPER_EXPIRED").length;
    const values = outcomes.map(item => item.outcomeR);
    const positive = values.filter(value => value > 0).reduce((sum, value) => sum + value, 0);
    const negative = Math.abs(values.filter(value => value < 0).reduce((sum, value) => sum + value, 0));
    return {
      open: openIds.length,
      wins,
      losses,
      expired,
      matured: outcomes.length,
      winRate: outcomes.length ? outcomes.filter(item => item.outcomeR > 0).length / outcomes.length : null,
      averageR: outcomes.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null,
      profitFactor: negative > 0 ? positive / negative : positive > 0 ? null : 0,
      performanceRows,
    };
  }

  async saveScan(result: AdaptiveScanResult): Promise<PersistedAdaptiveScan> {
    const runKey = `${PREFIX}:runs:${result.scannedAt}`;
    let candidatesInserted = 0;
    let openIds: string[] = [];

    const resolved = await this.resolveOpenCandidates(result);
    const history = await this.readOutcomeHistory();
    const historyCutoff = Date.now() - CANDIDATE_TTL_SECONDS * 1000;
    for (const [id, outcome] of Object.entries(history)) {
      if (outcome.closedAt < historyCutoff) delete history[id];
    }

    // Outcome history is keyed by candidate ID, making a retried write idempotent.
    for (const { id, record } of resolved.updates) {
      if (record.status !== "PAPER_OPEN" && record.outcomeR !== null && record.closedAt !== null) {
        const candidate = record.assessment.candidate;
        history[id] = {
          candidateId: id,
          strategyId: candidate.strategyId,
          regime: candidate.regime,
          outcomeR: record.outcomeR,
          status: record.status,
          symbol: candidate.symbol,
          timeframe: candidate.timeframe,
          direction: candidate.direction,
          exitPrice: record.exitPrice ?? candidate.entry ?? 0,
          resolutionReason: record.resolutionReason ?? "TIME_EXPIRY",
          closedAt: record.closedAt,
        };
      }
    }
    const retainedHistory = Object.fromEntries(
      Object.entries(history)
        .sort((a, b) => a[1].closedAt - b[1].closedAt)
        .slice(-MAX_OUTCOME_HISTORY),
    ) as OutcomeHistory;
    await this.redis.set(OUTCOME_HISTORY_KEY, retainedHistory, { ex: CANDIDATE_TTL_SECONDS });
    const performanceRows = buildPerformanceRows(retainedHistory);
    await this.redis.set(PERFORMANCE_KEY, performanceRows, { ex: CANDIDATE_TTL_SECONDS });

    for (const { id, record } of resolved.updates) {
      await this.redis.set(`${PREFIX}:candidates:${id}`, record, { ex: CANDIDATE_TTL_SECONDS });
    }

    for (const symbol of result.symbols) {
      const symbolIndexKey = `${PREFIX}:paper-open:${symbol.symbol}:${result.timeframe}`;
      const symbolOpenIds = resolved.symbolIndexes[symbol.symbol] ?? (await this.redis.get<string[]>(symbolIndexKey)) ?? [];
      for (const assessment of symbol.assessments) {
        const candidate = assessment.candidate;
        const id = candidate.id;
        const key = `${PREFIX}:candidates:${id}`;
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
        const inserted = await this.redis.set(key, record, { nx: true, ex: CANDIDATE_TTL_SECONDS });
        if (inserted === "OK") candidatesInserted++;
        const stored = inserted === "OK" ? record : await this.redis.get<StoredPaperCandidate>(key);
        if (stored?.status === "PAPER_OPEN") {
          symbolOpenIds.push(id);
        }
      }
      const uniqueSymbolOpenIds = [...new Set(symbolOpenIds)];
      await this.redis.set(symbolIndexKey, uniqueSymbolOpenIds, { ex: CANDIDATE_TTL_SECONDS });
      openIds.push(...uniqueSymbolOpenIds);
    }

    openIds = [...new Set(openIds)];
    await this.redis.set(OPEN_INDEX_KEY, openIds, { ex: CANDIDATE_TTL_SECONDS });
    await this.redis.set(`${PREFIX}:runs:${result.scannedAt}`, result, { ex: RUN_TTL_SECONDS });
    await this.redis.set(`${PREFIX}:latest`, {
      scannedAt: result.scannedAt,
      runKey,
      totalCandidates: result.totalCandidates,
      advisoryEligible: result.advisoryEligible,
    }, { ex: RUN_TTL_SECONDS });

    const paperSummary = await this.getPaperSummary();
    return {
      result,
      runKey,
      candidatesInserted,
      outcomesUpdated: resolved.updates.filter(item => item.record.status !== "PAPER_OPEN").length,
      paperSummary,
    };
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

/** Pulls previous paper results into the next scan. */
export async function runAndPersistAdaptiveScan(input: AdaptiveScanInput): Promise<PersistedAdaptiveScan> {
  const store = new AdaptiveStore();
  const performanceRows = input.performanceRows ?? await store.getPerformanceRows();
  const result = await runAdaptiveScan({ ...input, performanceRows });
  return store.saveScan(result);
}
