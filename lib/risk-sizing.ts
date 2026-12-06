/**
 * Research-only risk sizing primitives for Binance USDⓈ-M isolated positions.
 *
 * Deliberately requires caller-supplied, symbol-specific leverage and maintenance
 * bracket data. Binance tiers change and differ by symbol; never guess them.
 * No exchange order placement or read-back is performed here.
 */
export type Side = "LONG" | "SHORT";

export interface Candidate {
  symbol: string;
  side: Side;
  entry: number;
  stop: number;
  dailyRegime: string;
}

export interface OpenRisk {
  symbol: string;
  side: Side;
  dailyRegime: string;
  riskUsd: number;
}

export interface MaintenanceBracket {
  notionalFloor: number;
  notionalCap: number;
  maintMarginRatio: number;
  cum: number;
  maxLeverage: number;
  bracket: number;
}

export interface BinanceIsolatedConfig {
  leverage: number;
  maintenanceBrackets: MaintenanceBracket[];
  /** Extra isolated wallet margin in USDT, in addition to initial margin. */
  extraIsolatedMarginUsd?: number;
  /** Required price-distance buffer beyond the stop, as a fraction of entry. */
  liquidationBufferPct?: number;
}

export interface SizedCandidate {
  symbol: string;
  side: Side;
  entry: number;
  stop: number;
  stopDistancePct: number;
  targetRiskPct: number;
  actualRiskPct: number;
  riskUsd: number;
  quantity: number;
  notionalUsd: number;
  initialMarginUsd: number;
  isolatedWalletBalanceUsd: number;
  leverage: number;
  liquidationPriceEstimate: number | null;
  liquidationDistancePct: number | null;
  maintenanceBracket: number | null;
  clusterRiskBeforePct: number;
  clusterRiskAfterPct: number;
  status: "PREVIEW" | "SIZING_REJECTED";
  rejectionReason?: string;
  execution: "MANUAL_NOT_EXCHANGE_VERIFIED";
}

const finitePositive = (n: number) => Number.isFinite(n) && n > 0;

export function calculateBinanceIsolatedLiquidationPrice(input: {
  side: Side;
  entry: number;
  quantity: number;
  isolatedWalletBalanceUsd: number;
  bracket: MaintenanceBracket;
}): number {
  const { side, entry, quantity, isolatedWalletBalanceUsd, bracket } = input;
  const q = quantity;
  const mmr = bracket.maintMarginRatio;
  const cum = bracket.cum;
  if (![entry, q, isolatedWalletBalanceUsd, mmr, cum].every(Number.isFinite) ||
      entry <= 0 || q <= 0 || isolatedWalletBalanceUsd <= 0 ||
      mmr < 0 || mmr >= 1 || cum < 0) {
    throw new Error("Invalid Binance isolated liquidation inputs");
  }

  // Binance USDⓈ-M isolated formula; WB is the isolated wallet balance,
  // and TMM/UPNL for other contracts are zero in isolated mode.
  const numerator = side === "SHORT"
    ? isolatedWalletBalanceUsd + cum + q * entry
    : q * entry - isolatedWalletBalanceUsd - cum;
  const denominator = side === "SHORT"
    ? q * (1 + mmr)
    : q * (1 - mmr);
  const price = numerator / denominator;
  if (!finitePositive(price)) throw new Error("Liquidation estimate is not positive");
  return price;
}

function findBracket(notional: number, brackets: MaintenanceBracket[]) {
  return [...brackets]
    .sort((a, b) => a.notionalFloor - b.notionalFloor)
    .find(b => notional >= b.notionalFloor && notional <= b.notionalCap);
}

export function allocateRiskPreview(input: {
  equityUsd: number;
  candidates: Candidate[];
  openPositions: OpenRisk[];
  configBySymbol: Record<string, BinanceIsolatedConfig>;
  targetRiskPct?: number;
  aggregateRiskCapPct?: number;
}): SizedCandidate[] {
  const {
    equityUsd, candidates, openPositions, configBySymbol,
    targetRiskPct = 10, aggregateRiskCapPct = 20
  } = input;
  if (!finitePositive(equityUsd)) throw new Error("Equity must be positive");
  if (!finitePositive(targetRiskPct) || !finitePositive(aggregateRiskCapPct) ||
      targetRiskPct > 100 || aggregateRiskCapPct > 100) {
    throw new Error("Risk percentages must be between 0 and 100");
  }

  const existingRiskUsd = openPositions.reduce((sum, p) => {
    if (!Number.isFinite(p.riskUsd) || p.riskUsd < 0) throw new Error("Invalid open risk");
    return sum + p.riskUsd;
  }, 0);
  const rawRiskUsd = candidates.map(() => equityUsd * targetRiskPct / 100);
  const availableRiskUsd = Math.max(0, equityUsd * aggregateRiskCapPct / 100 - existingRiskUsd);
  const requestedRiskUsd = rawRiskUsd.reduce((a, b) => a + b, 0);
  const scale = requestedRiskUsd > 0 ? Math.min(1, availableRiskUsd / requestedRiskUsd) : 0;

  // The allocator is intentionally proportional across the complete candidate
  // batch, independent of iteration order.
  return candidates.map((candidate, index) => {
    const config = configBySymbol[candidate.symbol];
    const base = {
      symbol: candidate.symbol, side: candidate.side,
      entry: candidate.entry, stop: candidate.stop,
      stopDistancePct: Math.abs(candidate.entry - candidate.stop) / candidate.entry * 100,
      targetRiskPct, actualRiskPct: 0, riskUsd: 0, quantity: 0,
      notionalUsd: 0, initialMarginUsd: 0, isolatedWalletBalanceUsd: 0,
      leverage: config?.leverage ?? 0,
      liquidationPriceEstimate: null as number | null,
      liquidationDistancePct: null as number | null,
      maintenanceBracket: null as number | null,
      clusterRiskBeforePct: existingRiskUsd / equityUsd * 100,
      clusterRiskAfterPct: existingRiskUsd / equityUsd * 100,
      status: "SIZING_REJECTED" as const,
      execution: "MANUAL_NOT_EXCHANGE_VERIFIED" as const
    };
    const reject = (reason: string): SizedCandidate => ({ ...base, rejectionReason: reason });
    if (!finitePositive(candidate.entry) || !finitePositive(candidate.stop) ||
        (candidate.side === "LONG" ? candidate.stop >= candidate.entry : candidate.stop <= candidate.entry)) {
      return reject("INVALID_ENTRY_OR_STOP");
    }
    if (!config || !finitePositive(config.leverage)) return reject("BINANCE_SYMBOL_LEVERAGE_NOT_CONFIGURED");
    if (!Array.isArray(config.maintenanceBrackets) || config.maintenanceBrackets.length === 0) {
      return reject("BINANCE_MAINTENANCE_BRACKETS_MISSING");
    }
    if (config.maintenanceBrackets.some(b =>
      ![b.notionalFloor,b.notionalCap,b.maintMarginRatio,b.cum,b.maxLeverage,b.bracket].every(Number.isFinite) ||
      b.notionalFloor < 0 || b.notionalCap <= b.notionalFloor || b.maintMarginRatio < 0 ||
      b.maintMarginRatio >= 1 || b.cum < 0 || b.maxLeverage <= 0
    )) return reject("BINANCE_MAINTENANCE_BRACKETS_INVALID");

    const riskUsd = rawRiskUsd[index] * scale;
    if (riskUsd <= 0) return reject("AGGREGATE_OPEN_RISK_CAP_EXHAUSTED");
    const stopGap = Math.abs(candidate.entry - candidate.stop);
    const quantity = riskUsd / stopGap;
    const notionalUsd = quantity * candidate.entry;
    const initialMarginUsd = notionalUsd / config.leverage;
    const isolatedWalletBalanceUsd = initialMarginUsd + Math.max(0, config.extraIsolatedMarginUsd ?? 0);
    const bracket = findBracket(notionalUsd, config.maintenanceBrackets);
    if (!bracket) return reject("POSITION_NOTIONAL_OUTSIDE_CONFIGURED_BINANCE_BRACKETS");
    if (config.leverage > bracket.maxLeverage) return reject("LEVERAGE_EXCEEDS_BINANCE_BRACKET_MAXIMUM");

    let liquidation: number;
    try {
      liquidation = calculateBinanceIsolatedLiquidationPrice({
        side: candidate.side, entry: candidate.entry, quantity,
        isolatedWalletBalanceUsd, bracket
      });
    } catch {
      return reject("BINANCE_LIQUIDATION_ESTIMATE_FAILED");
    }
    const bufferPct = Math.max(0, config.liquidationBufferPct ?? 2);
    const liquidationDistancePct = candidate.side === "SHORT"
      ? (liquidation - candidate.entry) / candidate.entry * 100
      : (candidate.entry - liquidation) / candidate.entry * 100;
    const requiredDistancePct = base.stopDistancePct + bufferPct;
    const beyondStop = candidate.side === "SHORT"
      ? liquidation > candidate.stop * (1 + bufferPct / 100)
      : liquidation < candidate.stop * (1 - bufferPct / 100);
    const clusterRiskAfterPct = (existingRiskUsd + riskUsd) / equityUsd * 100;
    const sized: SizedCandidate = {
      ...base, actualRiskPct: riskUsd / equityUsd * 100, riskUsd, quantity,
      notionalUsd, initialMarginUsd, isolatedWalletBalanceUsd,
      liquidationPriceEstimate: liquidation, liquidationDistancePct,
      maintenanceBracket: bracket.bracket, clusterRiskAfterPct,
      status: "PREVIEW", rejectionReason: undefined
    };
    if (!beyondStop || liquidationDistancePct <= requiredDistancePct - bufferPct) {
      return { ...sized, status: "SIZING_REJECTED", rejectionReason: "LIQUIDATION_INSIDE_STOP_OR_BUFFER" };
    }
    return sized;
  });
}
