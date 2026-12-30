import type { Candle } from "../kraken";
import {
  assessAuctionContext,
  createAuctionCandidate,
  type AuctionCandle,
  type AuctionContext,
  type V30Candidate,
} from "./auction";

export interface V30MarketSnapshot {
  symbol: string;
  candles1d: readonly Candle[];
  candles4h: readonly Candle[];
  candles1h: readonly AuctionCandle[];
}

export interface V30Evaluation {
  version: "V30";
  strategy: "AUCTION_INTELLIGENCE";
  symbol: string;
  timeframe: "1D/4H/1H";
  signalIndex: number;
  context: AuctionContext;
  candidate: V30Candidate | null;
  status: "CONFIRMED" | "OBSERVING" | "INSUFFICIENT_DATA";
  reasons: string[];
}

/**
 * V30 is a standalone auction-led research engine.
 * It deliberately has no dependency on V29, the ten-strategy adaptive
 * evaluator, Chronos, persistence, notifications or exchange execution.
 *
 * The caller must supply chronologically ordered, closed candles from one
 * venue. Auction context itself excludes any 1D/1H bar not closed by the
 * selected 4H signal close.
 */
export function evaluateV30Auction(
  market: V30MarketSnapshot,
  signalIndex = market.candles4h.length - 1,
): V30Evaluation {
  if (!market.symbol.trim()) throw new Error("V30 requires a market symbol.");
  if (!Number.isInteger(signalIndex) || signalIndex < 0 || signalIndex >= market.candles4h.length) {
    throw new Error("V30 signal index is outside the 4H candle series.");
  }

  const context = assessAuctionContext({
    symbol: market.symbol,
    candles1d: market.candles1d,
    candles4h: market.candles4h,
    candles1h: market.candles1h,
    signalIndex,
  });
  const candidate = createAuctionCandidate({
    symbol: market.symbol,
    candles4h: market.candles4h,
    signalIndex,
    context,
  });
  const status = candidate ? "CONFIRMED" :
    context.marketState === "UNKNOWN" ? "INSUFFICIENT_DATA" : "OBSERVING";

  return {
    version: "V30",
    strategy: "AUCTION_INTELLIGENCE",
    symbol: market.symbol,
    timeframe: "1D/4H/1H",
    signalIndex,
    context,
    candidate,
    status,
    reasons: candidate ? context.evidence : [
      ...context.evidence,
      "No standalone auction setup currently satisfies daily bias, 4H location and 1H pressure confirmation.",
    ],
  };
}
