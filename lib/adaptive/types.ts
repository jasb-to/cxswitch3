export type Direction = "LONG" | "SHORT";

export type MarketRegime =
  | "TRENDING_UP"
  | "TRENDING_DOWN"
  | "RANGING"
  | "BREAKOUT_ATTEMPT"
  | "TRANSITION"
  | "HIGH_VOLATILITY"
  | "UNKNOWN";

export type StrategyFamily =
  | "FIBONACCI"
  | "BREAKOUT"
  | "REVERSAL"
  | "PRICE_IMBALANCE"
  | "CANDLESTICK"
  | "TREND"
  | "PATTERN"
  | "MOMENTUM"
  | "VOLUME"
  | "MARKET_STRUCTURE"
  | "EXPERIMENTAL";

export type StrategyImplementationStatus = "RESEARCH_ONLY" | "IMPLEMENTED" | "VALIDATED";

export interface StrategyDefinition {
  id: string;
  name: string;
  family: StrategyFamily;
  description: string;
  implementationStatus: StrategyImplementationStatus;
  requires: string[];
  caveats: string[];
}

export interface MarketFeatures {
  /** Directional efficiency ratio, expected range 0..1. */
  directionalEfficiency?: number;
  /** Normalised trend-strength measure, expected range 0..100. */
  trendStrength?: number;
  /** Volatility percentile, expected range 0..1. */
  volatilityPercentile?: number;
  /** True when recent range/ATR is compressed versus its own history. */
  rangeCompressed?: boolean;
  /** True when volume is unusually high versus its rolling baseline. */
  volumeExpansion?: boolean;
  /** Direction of confirmed higher-timeframe market structure. */
  structureDirection?: Direction | null;
  /** True only when price has closed beyond a previously defined range. */
  confirmedRangeBreak?: boolean;
}

export interface MarketRegimeAssessment {
  regime: MarketRegime;
  directionalBias: Direction | null;
  volatility: "LOW" | "NORMAL" | "HIGH" | "UNKNOWN";
  trendStrength: "WEAK" | "MODERATE" | "STRONG" | "UNKNOWN";
  reasons: string[];
  assessedAt: number;
  version: 1;
}

export interface StrategyPerformance {
  strategyId: string;
  /** Exact regime bucket, or "ALL" for the strategy-wide fallback. */
  regime: MarketRegime | "ALL";
  sampleSize: number;
  /** Must be explicitly earned through chronological walk-forward and holdout validation. */
  validationStatus: "UNVALIDATED" | "WALK_FORWARD_VALIDATED";
  wins: number;
  averageR: number;
  profitFactor: number | null;
  maxDrawdownR: number | null;
  updatedAt: number;
}

export interface StrategyCandidate {
  id: string;
  strategyId: string;
  symbol: string;
  timeframe: string;
  direction: Direction;
  regime: MarketRegime;
  setupDetected: boolean;
  confirmationDetected: boolean;
  entry: number | null;
  stop: number | null;
  target: number | null;
  rewardRisk: number | null;
  evidence: string[];
  detectedAt: number;
  /** Timestamp of the closed candle that confirmed this candidate. */
  entryCandleAt: number;
}

export type StrategyConfidence = "UNVALIDATED" | "LOW" | "MEDIUM" | "HIGH";

export interface StrategyAssessment {
  candidate: StrategyCandidate;
  performance: StrategyPerformance | null;
  confidence: StrategyConfidence;
  historicalWinRate: number | null;
  historicalAverageR: number | null;
  rankScore: number;
  status: "OBSERVING" | "FORMING" | "CONFIRMED" | "INVALID_RISK_PLAN";
  deliveryMode: "PAPER_ONLY" | "ADVISORY_ELIGIBLE";
  reasons: string[];
}
