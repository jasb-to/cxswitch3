import type { Candle } from "../kraken";
import { evaluateAdaptiveStrategies } from "./evaluate";
import { auctionConfirmsDirection, assessAuctionContext, createAuctionCandidate } from "./auction";
import type { AuctionCandle } from "./auction";
import { DEFAULT_EXECUTION_COSTS, simulateAdaptiveCandidate } from "./backtest";
import type { BacktestTrade, ExecutionCostAssumptions } from "./backtest";

export interface AuctionMarketHistory {
  symbol: string;
  candles1d: readonly Candle[];
  candles4h: readonly Candle[];
  candles1h: readonly AuctionCandle[];
}
export interface ComparisonMetrics {
  trades: number; wins: number; losses: number; winRate: number | null;
  averageNetR: number | null; profitFactor: number | null; maxDrawdownR: number | null;
}
export interface ComparisonSeries {
  development: ComparisonMetrics;
  walkForwardFolds: ComparisonMetrics[];
  holdout: ComparisonMetrics;
  walkForwardTrades: number;
  validationStatus: "PASS" | "FAIL" | "INSUFFICIENT_DATA";
  validationReasons: string[];
}
export interface AdaptiveComparisonReport {
  schemaVersion: 1;
  generatedAt: number;
  dataSource: "Binance spot public klines; 4H and 1D aggregated from 1H";
  timeframes: ["1D", "4H", "1H"];
  candleVolumeProfile: "OHLCV typical-price allocation proxy; not trade-at-price volume";
  orderFlow: "1H taker-buy minus taker-sell volume from Binance klines; hourly aggregation, not trade-by-trade footprint or order-book depth";
  positionPolicy: "Maximum one open position per symbol and strategy stream; next entry only after prior exit";
  aggregationBasis: "Pooled candidate streams across strategies and markets; not a capital-weighted portfolio";
  marketResults: Array<{ symbol: string; strategies: Array<{ strategyId: string; baseline: ComparisonSeries; auctionConfirmed: ComparisonSeries }>; auctionOnly: ComparisonSeries }>;
  assumptions: ExecutionCostAssumptions;
  marketCoverage: Array<{ symbol: string; dailyBars: number; fourHourBars: number; hourlyBars: number; first4hAt: number; last4hAt: number; status: string }>;
  strategies: Array<{ strategyId: string; baseline: ComparisonSeries; auctionConfirmed: ComparisonSeries }>;
  auctionOnly: ComparisonSeries;
  allTen: { baseline: ComparisonSeries; auctionConfirmed: ComparisonSeries };
  interpretation: string[];
}

const STRATEGY_IDS = [
  "market-structure", "break-of-structure", "support-resistance", "breakout-patterns",
  "fair-value-gap", "supply-demand-order-blocks", "momentum-indicators", "oscillators",
  "divergence", "volume-analysis",
] as const;
type Phase = "development" | "holdout" | "fold0" | "fold1" | "fold2" | "fold3";
type Buckets = Record<string, BacktestTrade[]>;

function metric(trades: BacktestTrade[]): ComparisonMetrics {
  const ordered = [...trades].sort((a, b) => a.exitAt - b.exitAt || a.signalAt - b.signalAt);
  const values = ordered.map(t => t.netR);
  const wins = values.filter(v => v > 0);
  const losses = values.filter(v => v < 0);
  const profit = wins.reduce((sum, value) => sum + value, 0);
  const loss = Math.abs(losses.reduce((sum, value) => sum + value, 0));
  let equity = 0, peak = 0, drawdown = 0;
  for (const value of values) {
    equity += value;
    peak = Math.max(peak, equity);
    drawdown = Math.max(drawdown, peak - equity);
  }
  return {
    trades: values.length, wins: wins.length, losses: losses.length,
    winRate: values.length ? wins.length / values.length : null,
    averageNetR: values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null,
    profitFactor: loss > 0 ? profit / loss : profit > 0 ? null : 0,
    maxDrawdownR: drawdown,
  };
}
function phaseBuckets(): Record<Phase, Buckets> {
  return {
    development: Object.fromEntries(STRATEGY_IDS.map(id => [id, []])),
    fold0: Object.fromEntries(STRATEGY_IDS.map(id => [id, []])),
    fold1: Object.fromEntries(STRATEGY_IDS.map(id => [id, []])),
    fold2: Object.fromEntries(STRATEGY_IDS.map(id => [id, []])),
    fold3: Object.fromEntries(STRATEGY_IDS.map(id => [id, []])),
    holdout: Object.fromEntries(STRATEGY_IDS.map(id => [id, []])),
  };
}
function addTrade(buckets: Record<Phase, Buckets>, phase: Phase, id: string, trade: BacktestTrade) {
  buckets[phase][id].push(trade);
}
function aggregateMetrics(reports: Record<Phase, Buckets>[], key: string): ComparisonSeries {
  const tradesFor = (phase: Phase) => reports.flatMap(report => report[phase][key] ?? []);
  const development = metric(tradesFor("development"));
  const folds = ([0, 1, 2, 3] as const).map(i => metric(tradesFor(`fold${i}` as Phase)));
  const holdout = metric(tradesFor("holdout"));
  const walkForwardTrades = folds.reduce((sum, item) => sum + item.trades, 0);
  const reasons: string[] = [];
  if (walkForwardTrades < 30 || folds.some(f => f.trades < 5) || holdout.trades < 10)
    reasons.push("Insufficient forward-fold or untouched holdout trade samples.");
  if (folds.some(f => f.averageNetR == null || f.averageNetR <= 0 || f.profitFactor == null || f.profitFactor <= 1))
    reasons.push("At least one forward fold failed positive net expectancy and profit-factor checks.");
  if (holdout.averageNetR == null || holdout.averageNetR <= 0 || holdout.profitFactor == null || holdout.profitFactor <= 1)
    reasons.push("Untouched holdout failed positive net expectancy and profit-factor checks.");
  const insufficient = walkForwardTrades < 30 || folds.some(f => f.trades < 5) || holdout.trades < 10;
  return {
    development, walkForwardFolds: folds, holdout, walkForwardTrades,
    validationStatus: insufficient ? "INSUFFICIENT_DATA" : reasons.length ? "FAIL" : "PASS",
    validationReasons: reasons,
  };
}
function phaseFor(index: number, developmentEnd: number, forwardEnd: number, total: number): { phase: Phase; endExclusive: number } | null {
  if (index < developmentEnd) return { phase: "development", endExclusive: developmentEnd };
  if (index < forwardEnd) {
    const span = forwardEnd - developmentEnd;
    const fold = Math.min(3, Math.floor(((index - developmentEnd) * 4) / Math.max(1, span)));
    const endExclusive = developmentEnd + Math.floor(span * (fold + 1) / 4);
    return { phase: `fold${fold}` as Phase, endExclusive };
  }
  if (index < total) return { phase: "holdout", endExclusive: total };
  return null;
}

/**
 * One comparative experiment: the ten families run unchanged on 4H; the same
 * candidate events are then re-scored with 1D bias + 4H auction location +
 * 1H pressure proxy. A standalone auction candidate is also measured.
 * All signal calculations use only candles closed by the 4H signal close.
 */
export function runAdaptiveComparisonBacktest(input: {
  markets: readonly AuctionMarketHistory[];
  generatedAt?: number;
  costs?: ExecutionCostAssumptions;
}): AdaptiveComparisonReport {
  const costs = input.costs ?? { ...DEFAULT_EXECUTION_COSTS };
  const marketReports: Array<{ symbol: string; baseline: Record<Phase, Buckets>; filtered: Record<Phase, Buckets>; auction: Record<Phase, Buckets> }> = [];
  const marketCoverage: AdaptiveComparisonReport["marketCoverage"] = [];
  const continuous = (bars: readonly Candle[], intervalMs: number) => bars.every((bar, i) => bar.timestamp % intervalMs === 0 && (i === 0 || bar.timestamp - bars[i - 1].timestamp === intervalMs));
  const validMarkets = input.markets.filter(m => m.candles4h.length >= 200 && m.candles1d.length >= 50 && m.candles1h.length >= 200 && continuous(m.candles4h, 4 * 60 * 60 * 1000) && continuous(m.candles1d, 24 * 60 * 60 * 1000) && continuous(m.candles1h, 60 * 60 * 1000));
  if (!validMarkets.length) throw new Error("No market has the minimum aligned history: 200 4H, 50 daily and 200 hourly closed candles.");

  for (const market of validMarkets) {
    const fourHour = [...market.candles4h];
    const daily = [...market.candles1d];
    const hourly = [...market.candles1h];
    const baseline = phaseBuckets(), filtered = phaseBuckets();
    const baselineNextSignal = Object.fromEntries(STRATEGY_IDS.map(id => [id, 0])) as Record<(typeof STRATEGY_IDS)[number], number>;
    const filteredNextSignal = Object.fromEntries(STRATEGY_IDS.map(id => [id, 0])) as Record<(typeof STRATEGY_IDS)[number], number>;
    let auctionNextSignal = 0;
    const auctionBuckets: Record<Phase, Buckets> = {
      development: { "auction-intelligence": [] }, fold0: { "auction-intelligence": [] },
      fold1: { "auction-intelligence": [] }, fold2: { "auction-intelligence": [] },
      fold3: { "auction-intelligence": [] }, holdout: { "auction-intelligence": [] },
    };
    const developmentEnd = Math.floor(fourHour.length * 0.6);
    const forwardEnd = Math.floor(fourHour.length * 0.8);
    for (let index = 59; index < fourHour.length - 1; index++) {
      const phaseInfo = phaseFor(index, developmentEnd, forwardEnd, fourHour.length);
      if (!phaseInfo) continue;
      const { phase, endExclusive } = phaseInfo;
      const prefix = fourHour.slice(0, index + 1);
      const evaluation = evaluateAdaptiveStrategies({
        symbol: market.symbol, timeframe: "4H", candles: prefix,
        now: fourHour[index].timestamp + 4 * 60 * 60 * 1000,
      });
      const context = assessAuctionContext({
        symbol: market.symbol, candles1d: daily, candles4h: fourHour,
        candles1h: hourly, signalIndex: index,
      });
      for (const candidate of evaluation.candidates) {
        const strategyId = candidate.strategyId as (typeof STRATEGY_IDS)[number];
        if (index >= baselineNextSignal[strategyId]) {
          const baseTrade = simulateAdaptiveCandidate(candidate, fourHour, index, endExclusive - 1, costs);
          if (baseTrade) {
            addTrade(baseline, phase, strategyId, baseTrade);
            baselineNextSignal[strategyId] = index + baseTrade.barsHeld + 1;
          }
        }
        if (auctionConfirmsDirection(context, candidate.direction) && index >= filteredNextSignal[strategyId]) {
          const filteredTrade = simulateAdaptiveCandidate(candidate, fourHour, index, endExclusive - 1, costs);
          if (filteredTrade) {
            addTrade(filtered, phase, strategyId, filteredTrade);
            filteredNextSignal[strategyId] = index + filteredTrade.barsHeld + 1;
          }
        }
      }
      const auctionCandidate = createAuctionCandidate({
        symbol: market.symbol, candles4h: fourHour, signalIndex: index, context,
      });
      if (auctionCandidate && index >= auctionNextSignal) {
        const trade = simulateAdaptiveCandidate(auctionCandidate, fourHour, index, endExclusive - 1, costs);
        if (trade) {
          auctionBuckets[phase]["auction-intelligence"].push(trade);
          auctionNextSignal = index + trade.barsHeld + 1;
        }
      }
    }
    marketReports.push({ symbol: market.symbol, baseline, filtered, auction: auctionBuckets });
    marketCoverage.push({
      symbol: market.symbol, dailyBars: daily.length, fourHourBars: fourHour.length, hourlyBars: hourly.length,
      first4hAt: fourHour[0].timestamp, last4hAt: fourHour.at(-1)!.timestamp,
      status: "INCLUDED",
    });
  }
  for (const market of input.markets.filter(m => !validMarkets.includes(m))) {
    marketCoverage.push({
      symbol: market.symbol, dailyBars: market.candles1d.length, fourHourBars: market.candles4h.length,
      hourlyBars: market.candles1h.length, first4hAt: market.candles4h[0]?.timestamp ?? 0,
      last4hAt: market.candles4h.at(-1)?.timestamp ?? 0,
      status: market.candles4h.length >= 200 && market.candles1d.length >= 50 && market.candles1h.length >= 200 ? "SKIPPED_NONCONTIGUOUS_HISTORY" : "SKIPPED_INSUFFICIENT_HISTORY",
    });
  }

  const strategies = STRATEGY_IDS.map(strategyId => ({
    strategyId,
    baseline: aggregateMetrics(marketReports.map(m => m.baseline), strategyId),
    auctionConfirmed: aggregateMetrics(marketReports.map(m => m.filtered), strategyId),
    marketResults: marketReports.map(m => ({
      symbol: m.symbol,
      baseline: aggregateMetrics([m.baseline], strategyId),
      auctionConfirmed: aggregateMetrics([m.filtered], strategyId),
    })),
  }));
  const allTenBaselineReports = marketReports.map(m => {
    const phases = phaseBuckets();
    for (const phase of Object.keys(phases) as Phase[])
      for (const id of STRATEGY_IDS) phases[phase][id] = m.baseline[phase][id];
    return phases;
  });
  const allTenFilteredReports = marketReports.map(m => {
    const phases = phaseBuckets();
    for (const phase of Object.keys(phases) as Phase[])
      for (const id of STRATEGY_IDS) phases[phase][id] = m.filtered[phase][id];
    return phases;
  });
  // Replace the synthetic single-family aggregation with all ten trade streams.
  const combineAll = (reports: Record<Phase, Buckets>[]) => {
    const merged = reports.map(report => {
      const result = phaseBuckets();
      for (const phase of Object.keys(result) as Phase[])
        result[phase][STRATEGY_IDS[0]] = STRATEGY_IDS.flatMap(id => report[phase][id]);
      return result;
    });
    return aggregateMetrics(merged, STRATEGY_IDS[0]);
  };
  const auctionOnly = aggregateMetrics(marketReports.map(m => m.auction), "auction-intelligence");
  return {
    schemaVersion: 1, generatedAt: input.generatedAt ?? Date.now(),
    dataSource: "Binance spot public klines; 4H and 1D aggregated from 1H",
    timeframes: ["1D", "4H", "1H"],
    candleVolumeProfile: "OHLCV typical-price allocation proxy; not trade-at-price volume",
    orderFlow: "1H taker-buy minus taker-sell volume from Binance klines; hourly aggregation, not trade-by-trade footprint or order-book depth",
    positionPolicy: "Maximum one open position per symbol and strategy stream; next entry only after prior exit",
    aggregationBasis: "Pooled candidate streams across strategies and markets; not a capital-weighted portfolio",
    marketResults: marketReports.map(m => ({
      symbol: m.symbol,
      strategies: STRATEGY_IDS.map(strategyId => ({
        strategyId,
        baseline: aggregateMetrics([m.baseline], strategyId),
        auctionConfirmed: aggregateMetrics([m.filtered], strategyId),
      })),
      auctionOnly: aggregateMetrics([m.auction], "auction-intelligence"),
    })),
    assumptions: { ...costs }, marketCoverage, strategies, auctionOnly,
    allTen: { baseline: combineAll(allTenBaselineReports), auctionConfirmed: combineAll(allTenFilteredReports) },
    interpretation: [
      "The ten baseline strategy rules are unchanged; the auction overlay is applied only after a baseline candidate forms.",
      "Auction confirmation requires completed 1D EMA21/EMA50 bias, a 4H candle-volume proxy profile location, and aligned 1H signed-volume pressure or a candle-based absorption proxy.",
      "The standalone Auction Intelligence row measures auction-only candidates separately from the overlay.",
      "Binance 1H taker-buy volume provides an hourly aggressor-side delta estimate, but not trade-by-trade footprint, queue absorption or historical order-book depth. Volume profile remains a typical-price OHLCV allocation proxy.",
      "Signals are evaluated at 4H close and entered at the next 4H open with adverse slippage and two-sided fees. Stop-first OHLC ambiguity is conservative.",
      "Each market uses chronological 60% development, 20% four forward folds and 20% untouched holdout; trades cannot cross a partition boundary.",
      "Each strategy has a separate single-position stream per market; a new candidate cannot enter until that stream exits. Different strategies may still overlap with each other.",
      "All-ten totals pool candidate streams across strategies and markets; they are not a capital-weighted portfolio. Correlated candidates are not independent votes.",
      "A PASS is a research gate only and does not promote strategies, unlock advisory mode, write live state, or alter V29.",
    ],
  };
}
