import type {
  StrategyAssessment,
  StrategyCandidate,
  StrategyConfidence,
  StrategyPerformance,
} from "./types";

const MIN_REWARD_RISK = 1.5;
const MIN_VALIDATION_SAMPLES = 30;

/**
 * Assesses every candidate independently. There is deliberately no global
 * winner-takes-all selection and no candidate can suppress another.
 *
 * Until a strategy has enough positive out-of-sample evidence, its output is
 * paper-only. This function never sends alerts or places orders.
 */
export function assessStrategyCandidates(
  candidates: readonly StrategyCandidate[],
  performanceRows: readonly StrategyPerformance[],
): StrategyAssessment[] {
  return candidates.map((candidate) => assessOne(candidate, performanceRows));
}

function assessOne(
  candidate: StrategyCandidate,
  performanceRows: readonly StrategyPerformance[],
): StrategyAssessment {
  const exact = performanceRows.find(
    (row) => row.strategyId === candidate.strategyId && row.regime === candidate.regime,
  );
  const fallback = performanceRows.find(
    (row) => row.strategyId === candidate.strategyId && row.regime === "ALL",
  );
  const performance = exact ?? fallback ?? null;
  const reasons: string[] = [];

  if (!candidate.setupDetected) {
    reasons.push("The strategy setup has not formed.");
  }
  if (candidate.setupDetected && !candidate.confirmationDetected) {
    reasons.push("Setup detected; required confirmation is still pending.");
  }

  const riskPlanValid = validRiskPlan(candidate);
  if (!riskPlanValid) {
    reasons.push("Entry, stop, target or minimum reward/risk is missing or invalid.");
  }

  if (performance) {
    reasons.push(`Historical sample: ${performance.sampleSize} outcomes for ${performance.regime} conditions.`);
    if (performance.validationStatus !== "WALK_FORWARD_VALIDATED") {
      reasons.push("Performance has not passed chronological walk-forward and untouched holdout validation.");
    }
    if (performance.sampleSize < MIN_VALIDATION_SAMPLES) {
      reasons.push(`Fewer than ${MIN_VALIDATION_SAMPLES} outcomes: edge remains unvalidated.`);
    }
    if (performance.averageR <= 0 || performance.profitFactor === null || performance.profitFactor <= 1) {
      reasons.push("Historical expectancy/profit factor does not currently demonstrate a positive edge.");
    }
  } else {
    reasons.push("No measured historical performance is available yet.");
  }

  const status: StrategyAssessment["status"] =
    !candidate.setupDetected ? "OBSERVING" :
    !candidate.confirmationDetected ? "FORMING" :
    !riskPlanValid ? "INVALID_RISK_PLAN" : "CONFIRMED";

  const validated = Boolean(
    performance &&
    performance.validationStatus === "WALK_FORWARD_VALIDATED" &&
    performance.sampleSize >= MIN_VALIDATION_SAMPLES &&
    performance.averageR > 0 &&
    performance.profitFactor !== null &&
    performance.profitFactor > 1,
  );

  return {
    candidate,
    performance,
    confidence: confidenceFor(performance),
    historicalWinRate: performance && performance.sampleSize > 0
      ? performance.wins / performance.sampleSize
      : null,
    historicalAverageR: performance?.averageR ?? null,
    rankScore: rankScore(performance),
    status,
    deliveryMode: validated ? "ADVISORY_ELIGIBLE" : "PAPER_ONLY",
    reasons,
  };
}

function validRiskPlan(candidate: StrategyCandidate): boolean {
  const { direction, entry, stop, target, rewardRisk } = candidate;
  if (
    entry === null || stop === null || target === null || rewardRisk === null ||
    ![entry, stop, target, rewardRisk].every(Number.isFinite) ||
    entry <= 0 || stop <= 0 || target <= 0 || rewardRisk < MIN_REWARD_RISK
  ) return false;

  return direction === "LONG"
    ? stop < entry && target > entry
    : stop > entry && target < entry;
}

function confidenceFor(performance: StrategyPerformance | null): StrategyConfidence {
  if (!performance || performance.validationStatus !== "WALK_FORWARD_VALIDATED" || performance.sampleSize < MIN_VALIDATION_SAMPLES) return "UNVALIDATED";
  if (performance.averageR <= 0 || performance.profitFactor === null || performance.profitFactor <= 1) return "LOW";
  if (performance.sampleSize < 60) return "LOW";
  if (performance.sampleSize < 100) return "MEDIUM";
  return "HIGH";
}

/** Ranking aid only; this score is not a win probability. */
function rankScore(performance: StrategyPerformance | null): number {
  if (!performance || performance.sampleSize <= 0) return 0;
  const sampleFactor = Math.min(1, performance.sampleSize / 100);
  const expectancyFactor = Math.max(-1, Math.min(2, performance.averageR));
  const profitFactor = performance.profitFactor === null
    ? 0
    : Math.max(0, Math.min(2, performance.profitFactor - 1));
  return Math.round((expectancyFactor * 20 + profitFactor * 10) * sampleFactor * 100) / 100;
}

export { MIN_REWARD_RISK, MIN_VALIDATION_SAMPLES };
