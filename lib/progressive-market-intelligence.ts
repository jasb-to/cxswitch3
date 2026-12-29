export type MarketDirection = "BULLISH" | "BEARISH" | "MIXED";
export type EvidenceStage = "NEUTRAL" | "WATCH" | "DEVELOPING" | "CONFIRMED";

export interface EvidenceSnapshot {
  dailyCondition?: string;
  developingDailyDirection?: string;
  fourHourMomentumPct?: number | null;
  latestCandleDirection?: string;
  lowerHighsLowerLows?: boolean;
  btcFourHourMomentumPct?: number | null;
  btcLowerHighsLowerLows?: boolean;
  [key: string]: unknown;
}
export interface MacroEvidence {
  regime?: string;
  marketCapChange24hPct?: number | null;
  usdtDominanceChangeSincePreviousScanPct?: number | null;
}
export interface ProgressiveAssessment {
  direction: MarketDirection;
  stage: EvidenceStage;
  bullishScore: number;
  bearishScore: number;
  confidenceGap: number;
  bullishEvidence: string[];
  bearishEvidence: string[];
  observedAt: string;
  version: 1;
}

const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

function evidenceFor(snapshot: EvidenceSnapshot, macro: MacroEvidence) {
  const bullish: Record<string, number> = {};
  const bearish: Record<string, number> = {};

  // Daily trend condition and developing EMA direction are one evidence family:
  // cap their combined contribution to avoid counting correlated measurements twice.
  const dailyBull = Math.max(
    snapshot.dailyCondition === "IMPROVING" ? 1.5 : 0,
    snapshot.developingDailyDirection === "LONG" ? 1.25 : 0
  );
  const dailyBear = Math.max(
    snapshot.dailyCondition === "DETERIORATING" ? 1.5 : 0,
    snapshot.developingDailyDirection === "SHORT" ? 1.25 : 0
  );
  if (dailyBull) bullish.daily_trend = dailyBull;
  if (dailyBear) bearish.daily_trend = dailyBear;

  // Momentum family: momentum and candle direction reinforce one another but
  // remain capped as a single family to avoid indicator stacking.
  const momentum = snapshot.fourHourMomentumPct;
  const bullMomentum = finite(momentum) && momentum > 0.25 ? 1.5 : 0;
  const bearMomentum = finite(momentum) && momentum < -0.25 ? 1.5 : 0;
  const bullCandle = snapshot.latestCandleDirection === "BULLISH" ? 0.5 : 0;
  const bearCandle = snapshot.latestCandleDirection === "BEARISH" ? 0.5 : 0;
  if (bullMomentum || bullCandle) bullish.momentum = Math.min(1.75, bullMomentum + bullCandle);
  if (bearMomentum || bearCandle) bearish.momentum = Math.min(1.75, bearMomentum + bearCandle);

  if (snapshot.lowerHighsLowerLows === true) bearish.structure = 2;
  // The inverse structure is not inferred from absence of bearish structure.
  // Higher-high/higher-low detection will be added as a distinct measured feature.

  if (macro.regime === "RISK_ON") bullish.macro = 1;
  if (macro.regime === "RISK_OFF") bearish.macro = 1;

  return { bullish, bearish };
}

function scoreWithPersistence(
  current: Record<string, number>,
  previous: Array<{ bullish?: Record<string, number>; bearish?: Record<string, number> }>,
  side: "bullish" | "bearish"
): number {
  let score = Object.values(current).reduce((sum, value) => sum + value, 0);
  const keys = Object.keys(current);
  for (const key of keys) {
    const priorCount = previous.slice(0, 3).filter(row => Number(row?.[side]?.[key] ?? 0) > 0).length;
    if (priorCount >= 2) score += 0.5;
  }
  return Math.round(score * 100) / 100;
}

function stageFor(score: number): EvidenceStage {
  if (score >= 5) return "CONFIRMED";
  if (score >= 3) return "DEVELOPING";
  if (score >= 1.5) return "WATCH";
  return "NEUTRAL";
}

export function evaluateProgressiveMarketIntelligence(input: {
  asset: EvidenceSnapshot;
  macro: MacroEvidence;
  previous?: Array<{ asset_context?: EvidenceSnapshot; macro_context?: MacroEvidence }>;
  observedAt?: string;
}): ProgressiveAssessment {
  const current = evidenceFor(input.asset, input.macro);
  const previous = (input.previous ?? []).map(row => evidenceFor(row.asset_context ?? {}, row.macro_context ?? {}));
  const bullishScore = scoreWithPersistence(current.bullish, previous, "bullish");
  const bearishScore = scoreWithPersistence(current.bearish, previous, "bearish");
  const confidenceGap = Math.abs(bullishScore - bearishScore);

  let direction: MarketDirection = "MIXED";
  let winningScore = Math.max(bullishScore, bearishScore);
  if (confidenceGap >= 1) direction = bullishScore > bearishScore ? "BULLISH" : "BEARISH";
  if (confidenceGap < 1 || winningScore < 1.5) direction = "MIXED";

  return {
    direction,
    stage: direction === "MIXED" ? "NEUTRAL" : stageFor(winningScore),
    bullishScore,
    bearishScore,
    confidenceGap: Math.round(confidenceGap * 100) / 100,
    bullishEvidence: Object.keys(current.bullish),
    bearishEvidence: Object.keys(current.bearish),
    observedAt: input.observedAt ?? new Date().toISOString(),
    version: 1
  };
}
