import type { MarketFeatures, MarketRegimeAssessment } from "./types";

/**
 * Deterministic first-pass regime classifier.
 *
 * This is a baseline, not the adaptive ML model. The feature contract is
 * intentionally explicit so historical labels can later train and validate
 * a learned classifier without changing strategy rules or V29.
 */
export function classifyMarketRegime(
  features: MarketFeatures,
  assessedAt = Date.now(),
): MarketRegimeAssessment {
  const reasons: string[] = [];
  const efficiency = finiteInRange(features.directionalEfficiency, 0, 1);
  const trend = finiteInRange(features.trendStrength, 0, 100);
  const volatility = finiteInRange(features.volatilityPercentile, 0, 1);
  const structure = features.structureDirection ?? null;

  const volatilityLabel =
    volatility === null ? "UNKNOWN" :
    volatility >= 0.85 ? "HIGH" :
    volatility <= 0.2 ? "LOW" : "NORMAL";

  const trendLabel =
    trend === null ? "UNKNOWN" :
    trend >= 30 ? "STRONG" :
    trend >= 18 ? "MODERATE" : "WEAK";

  let regime: MarketRegimeAssessment["regime"] = "UNKNOWN";
  let directionalBias: "LONG" | "SHORT" | null = null;

  if (volatilityLabel === "HIGH" && trendLabel !== "STRONG") {
    regime = "HIGH_VOLATILITY";
    reasons.push("Volatility is in the top 15% of its reference distribution.");
  } else if (features.confirmedRangeBreak && features.volumeExpansion) {
    regime = "BREAKOUT_ATTEMPT";
    directionalBias = structure;
    reasons.push("A closed-candle range break is accompanied by volume expansion.");
  } else if (
    structure &&
    efficiency !== null && efficiency >= 0.35 &&
    trend !== null && trend >= 18
  ) {
    regime = structure === "LONG" ? "TRENDING_UP" : "TRENDING_DOWN";
    directionalBias = structure;
    reasons.push("Market structure, directional efficiency and trend strength agree.");
  } else if (
    efficiency !== null && efficiency < 0.2 &&
    (trend === null || trend < 18)
  ) {
    regime = "RANGING";
    reasons.push("Directional efficiency and trend strength are both weak.");
  } else if (
    features.rangeCompressed ||
    (efficiency !== null && efficiency >= 0.2 && efficiency < 0.35)
  ) {
    regime = "TRANSITION";
    reasons.push("Price action is compressed or between clear range and trend conditions.");
  } else {
    reasons.push("Insufficient or conflicting features; no confident regime classification.");
  }

  if (volatilityLabel !== "UNKNOWN") {
    reasons.push(`Volatility classification: ${volatilityLabel.toLowerCase()}.`);
  }
  if (trendLabel !== "UNKNOWN") {
    reasons.push(`Trend-strength classification: ${trendLabel.toLowerCase()}.`);
  }

  return {
    regime,
    directionalBias,
    volatility: volatilityLabel,
    trendStrength: trendLabel,
    reasons,
    assessedAt,
    version: 1,
  };
}

function finiteInRange(value: number | undefined, min: number, max: number): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= min && value <= max
    ? value
    : null;
}
