import type { Candle } from "../kraken";
import { evaluateAdaptiveStrategies } from "./evaluate";
import type { Direction, StrategyCandidate } from "./types";

export interface ExecutionCostAssumptions {
  slippageBpsPerSide: number;
  feeBpsPerSide: number;
  maxHoldingBars: number;
}
export const DEFAULT_EXECUTION_COSTS: Readonly<ExecutionCostAssumptions> = Object.freeze({
  slippageBpsPerSide: 5, feeBpsPerSide: 6, maxHoldingBars: 30,
});
export interface BacktestTrade {
  candidateId: string; strategyId: string; direction: Direction; signalAt: number;
  entryAt: number; entryPrice: number; exitAt: number; exitPrice: number;
  exitReason: "STOP" | "TARGET" | "TIME_EXPIRY"; barsHeld: number;
  grossR: number; feesR: number; netR: number;
}
export interface WindowMetrics {
  startIndex: number; endIndex: number; trades: number; wins: number; losses: number;
  winRate: number | null; averageR: number | null; profitFactor: number | null;
  maxDrawdownR: number | null; tradesDetail: BacktestTrade[];
}
export interface StrategyWalkForwardReport {
  strategyId: string; development: WindowMetrics; walkForwardFolds: WindowMetrics[];
  holdout: WindowMetrics;
  walkForwardTrades: number; validationStatus: "PASS" | "FAIL" | "INSUFFICIENT_DATA";
  validationReasons: string[];
}
export interface AdaptiveWalkForwardReport {
  schemaVersion: 1; generatedAt: number; symbol: string; timeframe: string; candleCount: number;
  split: { developmentEndIndex: number; walkForwardStartIndex: number; holdoutStartIndex: number; foldCount: number };
  assumptions: ExecutionCostAssumptions; strategies: StrategyWalkForwardReport[];
}
const STRATEGY_IDS = [
  "market-structure", "break-of-structure", "support-resistance", "breakout-patterns",
  "fair-value-gap", "supply-demand-order-blocks", "momentum-indicators", "oscillators",
  "divergence", "volume-analysis",
] as const;
const validCosts = (c: ExecutionCostAssumptions) =>
  Number.isFinite(c.slippageBpsPerSide) && c.slippageBpsPerSide >= 0 &&
  Number.isFinite(c.feeBpsPerSide) && c.feeBpsPerSide >= 0 &&
  Number.isInteger(c.maxHoldingBars) && c.maxHoldingBars >= 1;
function slipped(price: number, direction: Direction, side: "ENTRY" | "EXIT", bps: number): number {
  const adverse = (direction === "LONG") === (side === "ENTRY");
  return price * (1 + (adverse ? 1 : -1) * bps / 10_000);
}

/** Next-open execution, adverse slippage, two-sided fees, gap handling and stop-first OHLC ambiguity. */
export function simulateAdaptiveCandidate(
  candidate: StrategyCandidate, candles: readonly Candle[], signalIndex: number, endIndex: number,
  costs: ExecutionCostAssumptions = DEFAULT_EXECUTION_COSTS,
): BacktestTrade | null {
  if (!validCosts(costs)) throw new Error("Invalid execution-cost assumptions.");
  const entryIndex = signalIndex + 1;
  if (signalIndex < 0 || entryIndex > endIndex || endIndex >= candles.length) return null;
  if (candidate.entry == null || candidate.stop == null || candidate.target == null) return null;
  const first = candles[entryIndex], direction = candidate.direction;
  const invalidAtOpen = direction === "LONG"
    ? first.open <= candidate.stop || first.open >= candidate.target
    : first.open >= candidate.stop || first.open <= candidate.target;
  if (invalidAtOpen) return null;
  const entryPrice = slipped(first.open, direction, "ENTRY", costs.slippageBpsPerSide);
  const entryStillValid = direction === "LONG"
    ? entryPrice > candidate.stop && entryPrice < candidate.target
    : entryPrice < candidate.stop && entryPrice > candidate.target;
  if (!entryStillValid) return null;
  const risk = Math.abs(entryPrice - candidate.stop);
  if (!(risk > 0) || !Number.isFinite(risk)) return null;
  const lastIndex = Math.min(endIndex, entryIndex + costs.maxHoldingBars - 1);
  let exitPrice = candles[lastIndex].close;
  let exitReason: BacktestTrade["exitReason"] = "TIME_EXPIRY";
  let exitIndex = lastIndex;
  for (let index = entryIndex; index <= lastIndex; index++) {
    const bar = candles[index];
    const stopGap = direction === "LONG" ? bar.open <= candidate.stop : bar.open >= candidate.stop;
    const targetGap = direction === "LONG" ? bar.open >= candidate.target : bar.open <= candidate.target;
    if (stopGap) { exitPrice = bar.open; exitReason = "STOP"; exitIndex = index; break; }
    if (targetGap) { exitPrice = bar.open; exitReason = "TARGET"; exitIndex = index; break; }
    const stopHit = direction === "LONG" ? bar.low <= candidate.stop : bar.high >= candidate.stop;
    const targetHit = direction === "LONG" ? bar.high >= candidate.target : bar.low <= candidate.target;
    if (stopHit) { exitPrice = candidate.stop; exitReason = "STOP"; exitIndex = index; break; }
    if (targetHit) { exitPrice = candidate.target; exitReason = "TARGET"; exitIndex = index; break; }
  }
  const executedExit = slipped(exitPrice, direction, "EXIT", costs.slippageBpsPerSide);
  const signedMove = direction === "LONG" ? executedExit - entryPrice : entryPrice - executedExit;
  const grossR = signedMove / risk;
  const feesR = ((entryPrice + executedExit) * costs.feeBpsPerSide / 10_000) / risk;
  return {
    candidateId: candidate.id, strategyId: candidate.strategyId, direction,
    signalAt: candles[signalIndex].timestamp, entryAt: first.timestamp, entryPrice,
    exitAt: candles[exitIndex].timestamp, exitPrice: executedExit, exitReason,
    barsHeld: exitIndex - entryIndex + 1, grossR, feesR, netR: grossR - feesR,
  };
}
function metrics(trades: BacktestTrade[], startIndex: number, endIndex: number): WindowMetrics {
  const values = trades.map(t => t.netR), wins = values.filter(v => v > 0), losses = values.filter(v => v < 0);
  const grossProfit = wins.reduce((s, v) => s + v, 0), grossLoss = Math.abs(losses.reduce((s, v) => s + v, 0));
  let equity = 0, peak = 0, maxDrawdownR = 0;
  for (const value of values) { equity += value; peak = Math.max(peak, equity); maxDrawdownR = Math.max(maxDrawdownR, peak - equity); }
  return {
    startIndex, endIndex, trades: values.length, wins: wins.length, losses: losses.length,
    winRate: values.length ? wins.length / values.length : null,
    averageR: values.length ? values.reduce((s, v) => s + v, 0) / values.length : null,
    profitFactor: grossLoss > 0 ? grossProfit / grossLoss : grossProfit > 0 ? null : 0,
    maxDrawdownR, tradesDetail: trades,
  };
}
function evaluateWindow(candles: readonly Candle[], startIndex: number, endIndex: number, costs: ExecutionCostAssumptions): Map<string, WindowMetrics> {
  const trades = new Map<string, BacktestTrade[]>();
  const seen = new Set<string>();
  for (let signalIndex = Math.max(59, startIndex); signalIndex < endIndex; signalIndex++) {
    const evaluation = evaluateAdaptiveStrategies({
      symbol: "BACKTEST", timeframe: "4H", candles: candles.slice(0, signalIndex + 1),
      now: candles[signalIndex].timestamp,
    });
    for (const candidate of evaluation.candidates) {
      if (seen.has(candidate.id)) continue;
      seen.add(candidate.id);
      const trade = simulateAdaptiveCandidate(candidate, candles, signalIndex, endIndex - 1, costs);
      if (trade) {
        const group = trades.get(candidate.strategyId) ?? [];
        group.push(trade);
        trades.set(candidate.strategyId, group);
      }
    }
  }
  return new Map(STRATEGY_IDS.map(id => [id, metrics(trades.get(id) ?? [], startIndex, endIndex)]));
}

/** 60% development, four sequential 5% forward folds, final 20% untouched holdout. */
export function runAdaptiveWalkForward(input: {
  symbol: string; timeframe: string; candles: readonly Candle[];
  generatedAt?: number; costs?: ExecutionCostAssumptions;
}): AdaptiveWalkForwardReport {
  const candles = [...input.candles];
  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    if (![c.timestamp, c.open, c.high, c.low, c.close, c.volume].every(Number.isFinite) ||
      c.timestamp <= 0 || c.open <= 0 || c.high < Math.max(c.open, c.close) ||
      c.low > Math.min(c.open, c.close) || c.low <= 0 || c.volume < 0 ||
      (i > 0 && c.timestamp <= candles[i - 1].timestamp)) throw new Error("Invalid or non-chronological OHLCV input.");
  }
  if (candles.length < 200) throw new Error("At least 200 closed candles are required for chronological validation.");
  const costs = input.costs ?? { ...DEFAULT_EXECUTION_COSTS };
  if (!validCosts(costs)) throw new Error("Invalid execution-cost assumptions.");
  const developmentEnd = Math.floor(candles.length * 0.6), forwardEnd = Math.floor(candles.length * 0.8);
  const foldCount = 4;
  const strategies = STRATEGY_IDS.map(strategyId => {
    const developmentResults = evaluateWindow(candles, 59, developmentEnd, costs);
    const foldResults: Map<string, WindowMetrics>[] = [];
    for (let fold = 0; fold < foldCount; fold++) {
      const start = developmentEnd + Math.floor((forwardEnd - developmentEnd) * fold / foldCount);
      const end = developmentEnd + Math.floor((forwardEnd - developmentEnd) * (fold + 1) / foldCount);
      foldResults.push(evaluateWindow(candles, start, end, costs));
    }
    const holdoutResults = evaluateWindow(candles, forwardEnd, candles.length, costs);
    const development = developmentResults.get(strategyId)!;
    const folds = foldResults.map(result => result.get(strategyId)!);
    const holdout = holdoutResults.get(strategyId)!;
    const forwardTrades = folds.reduce((sum, fold) => sum + fold.trades, 0);
    const reasons: string[] = [];
    const insufficient = forwardTrades < 30 || folds.some(f => f.trades < 5) || holdout.trades < 10;
    if (insufficient) reasons.push("Insufficient forward-fold or untouched holdout trade samples.");
    if (folds.some(f => f.averageR == null || f.averageR <= 0 || f.profitFactor == null || f.profitFactor <= 1))
      reasons.push("At least one forward fold failed positive net expectancy and profit-factor checks.");
    if (holdout.averageR == null || holdout.averageR <= 0 || holdout.profitFactor == null || holdout.profitFactor <= 1)
      reasons.push("Untouched holdout failed positive net expectancy and profit-factor checks.");
    return {
      strategyId, development, walkForwardFolds: folds, holdout, walkForwardTrades: forwardTrades,
      validationStatus: insufficient ? "INSUFFICIENT_DATA" as const : reasons.length ? "FAIL" as const : "PASS" as const,
      validationReasons: reasons,
    };
  });
  return {
    schemaVersion: 1, generatedAt: input.generatedAt ?? Date.now(),
    symbol: input.symbol, timeframe: input.timeframe, candleCount: candles.length,
    split: { developmentEndIndex: developmentEnd, walkForwardStartIndex: developmentEnd, holdoutStartIndex: forwardEnd, foldCount },
    assumptions: { ...costs }, strategies,
  };
}
