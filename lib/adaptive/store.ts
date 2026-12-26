import { Redis } from "../supabase-kv";
import { runAdaptiveScan } from "./scan";
import type { AdaptiveScanInput, AdaptiveScanResult } from "./scan";
import type { StrategyAssessment } from "./types";

const PREFIX = "cxswitch:adaptive:v1";
const RUN_TTL_SECONDS = 30 * 24 * 60 * 60;
const CANDIDATE_TTL_SECONDS = 90 * 24 * 60 * 60;

export interface StoredPaperCandidate {
  schemaVersion: 1;
  status: "PAPER_OPEN";
  firstDetectedAt: number;
  lastSeenAt: number;
  assessment: StrategyAssessment;
}

export interface PersistedAdaptiveScan {
  result: AdaptiveScanResult;
  runKey: string;
  candidatesInserted: number;
}

/**
 * Isolated adaptive KV namespace. It shares the existing Redis-compatible
 * transport only; it never reads or writes V29 state keys or trade records.
 */
export class AdaptiveStore {
  private readonly redis = new Redis();

  async saveScan(result: AdaptiveScanResult): Promise<PersistedAdaptiveScan> {
    const runKey = `${PREFIX}:runs:${result.scannedAt}`;
    let candidatesInserted = 0;

    for (const symbol of result.symbols) {
      for (const assessment of symbol.assessments) {
        const candidate = assessment.candidate;
        const key = `${PREFIX}:candidates:${candidate.id}`;
        const record: StoredPaperCandidate = {
          schemaVersion: 1,
          status: "PAPER_OPEN",
          firstDetectedAt: candidate.detectedAt,
          lastSeenAt: result.scannedAt,
          assessment,
        };
        // NX makes repeated scans of the same symbol/timeframe/candle idempotent.
        const inserted = await this.redis.set(key, record, {
          nx: true,
          ex: CANDIDATE_TTL_SECONDS,
        });
        if (inserted === "OK") candidatesInserted++;
      }
    }

    await this.redis.set(runKey, result, { ex: RUN_TTL_SECONDS });
    await this.redis.set(`${PREFIX}:latest`, {
      scannedAt: result.scannedAt,
      runKey,
      totalCandidates: result.totalCandidates,
      advisoryEligible: result.advisoryEligible,
    }, { ex: RUN_TTL_SECONDS });

    return { result, runKey, candidatesInserted };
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
    if (!runKey.startsWith(`${PREFIX}:runs:`)) {
      throw new Error("Invalid adaptive scan key.");
    }
    return this.redis.get<AdaptiveScanResult>(runKey);
  }

  async getPaperCandidate(candidateId: string): Promise<StoredPaperCandidate | null> {
    if (!candidateId || candidateId.split(":").length !== 5 || candidateId.includes("/")) {
      throw new Error("Invalid adaptive candidate ID.");
    }
    return this.redis.get<StoredPaperCandidate>(`${PREFIX}:candidates:${candidateId}`);
  }
}

/** Scan and persist a paper-only snapshot. No notification or execution side effects. */
export async function runAndPersistAdaptiveScan(
  input: AdaptiveScanInput,
): Promise<PersistedAdaptiveScan> {
  const result = await runAdaptiveScan(input);
  return new AdaptiveStore().saveScan(result);
}
