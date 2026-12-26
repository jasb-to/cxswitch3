import type { StrategyDefinition } from "./types";

/**
 * Focused first-wave strategy catalogue.
 *
 * These ten were selected for crypto relevance, objective rule potential,
 * complementary market coverage and feasibility with timestamped OHLCV data.
 * They remain RESEARCH_ONLY until deterministic evaluators and out-of-sample
 * evidence exist. Catalogue inclusion is not evidence of profitability.
 */
export const STRATEGY_REGISTRY: readonly StrategyDefinition[] = [
  {
    id: "market-structure",
    name: "Market Structure",
    family: "MARKET_STRUCTURE",
    description: "Confirmed higher highs/lows and lower highs/lows to classify trend and structure.",
    implementationStatus: "RESEARCH_ONLY",
    requires: ["confirmed swing highs/lows", "sequence classification"],
    caveats: ["Use confirmed pivots only; account for pivot confirmation delay."],
  },
  {
    id: "break-of-structure",
    name: "Break of Structure / Change of Character",
    family: "MARKET_STRUCTURE",
    description: "Closed-candle breaks of protected swings, distinguishing continuation (BoS) from potential reversal (CoC).",
    implementationStatus: "RESEARCH_ONLY",
    requires: ["prior structure direction", "protected swing", "closed-candle break", "break buffer"],
    caveats: ["Distinguish wick sweeps from confirmed closes; CoC is not a reversal guarantee."],
  },
  {
    id: "support-resistance",
    name: "Support & Resistance",
    family: "MARKET_STRUCTURE",
    description: "Repeatedly tested horizontal price levels and zones, including rejection and reclaim behaviour.",
    implementationStatus: "RESEARCH_ONLY",
    requires: ["confirmed pivots", "zone clustering", "touch/rejection history"],
    caveats: ["Avoid treating every historical pivot as equally important."],
  },
  {
    id: "breakout-patterns",
    name: "Breakouts & Retests",
    family: "BREAKOUT",
    description: "Breaks from objectively defined consolidations, followed by optional retest/hold confirmation.",
    implementationStatus: "RESEARCH_ONLY",
    requires: ["confirmed consolidation", "closed-candle range break", "volume context", "retest state"],
    caveats: ["Do not confirm with unfinished candles; model failed breakouts separately."],
  },
  {
    id: "fair-value-gap",
    name: "Fair Value Gaps (FVG)",
    family: "PRICE_IMBALANCE",
    description: "Three-candle price imbalances and subsequent mitigation or rejection.",
    implementationStatus: "RESEARCH_ONLY",
    requires: ["three closed candles", "gap bounds", "mitigation state"],
    caveats: ["Define wick/body convention and when a gap is considered filled."],
  },
  {
    id: "supply-demand-order-blocks",
    name: "Supply & Demand / Order Blocks",
    family: "PRICE_IMBALANCE",
    description: "Zones preceding measurable directional displacement, tracked through retests and mitigation.",
    implementationStatus: "RESEARCH_ONLY",
    requires: ["origin candle/zone", "displacement threshold", "mitigation state"],
    caveats: ["Zone selection and invalidation must be deterministic."],
  },
  {
    id: "momentum-indicators",
    name: "Momentum",
    family: "MOMENTUM",
    description: "MACD, moving-average momentum and Supertrend for directional strength and shifts.",
    implementationStatus: "RESEARCH_ONLY",
    requires: ["closed OHLC candles", "fixed indicator parameters", "directional state"],
    caveats: ["Correlated indicators are features, not independent votes."],
  },
  {
    id: "oscillators",
    name: "Oscillators",
    family: "MOMENTUM",
    description: "RSI and Stochastic for momentum extremes, turns and regime-dependent confirmation.",
    implementationStatus: "RESEARCH_ONLY",
    requires: ["closed candle series", "fixed indicator parameters", "slope/turn state"],
    caveats: ["Extreme readings can persist during strong trends."],
  },
  {
    id: "divergence",
    name: "Divergence",
    family: "REVERSAL",
    description: "Price/indicator disagreement using matched, confirmed pivots.",
    implementationStatus: "RESEARCH_ONLY",
    requires: ["matched price pivots", "matched indicator pivots", "confirmation"],
    caveats: ["Pivot matching must be time-aligned and non-repainting."],
  },
  {
    id: "volume-analysis",
    name: "Volume Analysis",
    family: "VOLUME",
    description: "Volume expansion, VWAP and volume-distribution context to qualify participation.",
    implementationStatus: "RESEARCH_ONLY",
    requires: ["volume history", "VWAP or volume-profile calculation", "session convention"],
    caveats: ["Spot crypto volume is venue-specific; Kraken volume is not the whole market."],
  },
] as const;

export function getStrategyDefinition(id: string): StrategyDefinition | undefined {
  return STRATEGY_REGISTRY.find((strategy) => strategy.id === id);
}
