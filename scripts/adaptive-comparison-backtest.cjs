#!/usr/bin/env node
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");

require.extensions[".ts"] = (module, filename) => {
  const source = fs.readFileSync(filename, "utf8");
  const output = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  module._compile(output, filename);
};

const { runAdaptiveComparisonBacktest } = require("../lib/adaptive/comparison-backtest.ts");

const API = "https://data-api.binance.vision/api/v3/klines";
const HISTORY_DAYS = 365;
const PAGE_LIMIT = 1000;
const HOUR = 60 * 60 * 1000;
const SYMBOLS = [
  "BTC", "DOGE", "ETH", "HYPE", "LIGHTER", "LINK",
  "NEAR", "SOL", "SUI", "VIRTUAL", "ZEC",
];
let lastRequestAt = 0;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function fetchHourly(symbol, startMs, nowMs) {
  const exchangeSymbol = `${symbol}USDT`;
  let cursor = Math.floor(startMs / HOUR) * HOUR;
  const byTimestamp = new Map();
  for (let page = 0; page < 12; page++) {
    const wait = Math.max(0, 250 - (Date.now() - lastRequestAt));
    if (wait) await sleep(wait);
    const url = new URL(API);
    url.searchParams.set("symbol", exchangeSymbol);
    url.searchParams.set("interval", "1h");
    url.searchParams.set("startTime", String(cursor));
    url.searchParams.set("endTime", String(nowMs));
    url.searchParams.set("limit", String(PAGE_LIMIT));
    const response = await fetch(url, { signal: AbortSignal.timeout(20_000) });
    lastRequestAt = Date.now();
    if (!response.ok) {
      const body = await response.text();
      throw new Error(`Binance HTTP ${response.status} for ${exchangeSymbol}: ${body.slice(0, 180)}`);
    }
    const rows = await response.json();
    if (!Array.isArray(rows)) throw new Error(`Unexpected Binance kline response for ${exchangeSymbol}`);
    if (!rows.length) break;
    let lastOpen = cursor - HOUR;
    for (const row of rows) {
      const timestamp = Number(row[0]);
      const closeTime = Number(row[6]);
      if (!Number.isFinite(timestamp) || !Number.isFinite(closeTime) || closeTime >= nowMs) continue;
      lastOpen = Math.max(lastOpen, timestamp);
      byTimestamp.set(timestamp, {
        timestamp, open: Number(row[1]), high: Number(row[2]), low: Number(row[3]),
        close: Number(row[4]), volume: Number(row[5]), takerBuyVolume: Number(row[9]),
      });
    }
    if (rows.length < PAGE_LIMIT || lastOpen < cursor) break;
    const nextCursor = lastOpen + HOUR;
    if (nextCursor <= cursor || nextCursor >= nowMs) break;
    cursor = nextCursor;
  }
  return [...byTimestamp.values()].sort((a, b) => a.timestamp - b.timestamp);
}

function longestContinuousHourlyRun(bars) {
  if (!bars.length) return [];
  let bestStart = 0, bestEnd = 1, runStart = 0;
  for (let i = 1; i <= bars.length; i++) {
    if (i < bars.length && bars[i].timestamp - bars[i - 1].timestamp === HOUR) continue;
    if (i - runStart > bestEnd - bestStart) { bestStart = runStart; bestEnd = i; }
    runStart = i;
  }
  return bars.slice(bestStart, bestEnd);
}

function aggregateHourly(hourly, bucketHours) {
  const bucketMs = bucketHours * HOUR;
  const groups = new Map();
  for (const candle of hourly) {
    const bucket = Math.floor(candle.timestamp / bucketMs) * bucketMs;
    if (!groups.has(bucket)) groups.set(bucket, []);
    groups.get(bucket).push(candle);
  }
  return [...groups.entries()].sort((a, b) => a[0] - b[0]).flatMap(([timestamp, bars]) => {
    bars.sort((a, b) => a.timestamp - b.timestamp);
    if (bars.length !== bucketHours || bars[0].timestamp !== timestamp ||
        bars.at(-1).timestamp !== timestamp + (bucketHours - 1) * HOUR) return [];
    return [{
      timestamp,
      open: bars[0].open,
      high: Math.max(...bars.map(c => c.high)),
      low: Math.min(...bars.map(c => c.low)),
      close: bars.at(-1).close,
      volume: bars.reduce((sum, c) => sum + c.volume, 0),
      takerBuyVolume: bars.reduce((sum, c) => sum + c.takerBuyVolume, 0),
    }];
  });
}

function validCandle(c) {
  return [c.timestamp, c.open, c.high, c.low, c.close, c.volume].every(Number.isFinite) &&
    c.timestamp > 0 && c.open > 0 && c.low > 0 && c.high >= Math.max(c.open, c.close) &&
    c.low <= Math.min(c.open, c.close) && c.volume >= 0 &&
    (c.takerBuyVolume == null || (Number.isFinite(c.takerBuyVolume) && c.takerBuyVolume >= 0 && c.takerBuyVolume <= c.volume + 1e-8));
}

async function loadMarket(symbol, nowMs, startMs) {
  try {
    const hourly = await fetchHourly(symbol, startMs, nowMs);
    const fourHour = aggregateHourly(hourly, 4);
    const daily = aggregateHourly(hourly, 24);
    const market = { symbol, candles1d: daily, candles4h: fourHour, candles1h: hourly };
    if ([...daily, ...fourHour, ...hourly].some(c => !validCandle(c))) throw new Error("Invalid OHLCV/taker-buy row received.");
    return market;
  } catch (error) {
    return { symbol, candles1d: [], candles4h: [], candles1h: [], fetchError: String(error) };
  }
}

const fmt = value => value == null ? "—" : Number(value).toFixed(2);

async function main() {
  const now = Date.now();
  const startMs = now - HISTORY_DAYS * 24 * HOUR;
  console.log(`Fetching up to ${HISTORY_DAYS} days of Binance spot 1H klines for ${SYMBOLS.length} CX Switch markets...`);
  console.log("4H and 1D bars will be aggregated from the same closed hourly source; taker-buy volume is retained.");
  const markets = [];
  for (const symbol of SYMBOLS) {
    const market = await loadMarket(symbol, now, startMs);
    markets.push(market);
    console.log(`${symbol}: 1D=${market.candles1d.length}, 4H=${market.candles4h.length}, 1H=${market.candles1h.length}${market.fetchError ? ` · ${market.fetchError}` : ""}`);
  }
  const report = runAdaptiveComparisonBacktest({
    markets,
    generatedAt: now,
    costs: { slippageBpsPerSide: 5, feeBpsPerSide: 6, maxHoldingBars: 30 },
  });
  const outputDir = path.join(process.cwd(), "artifacts");
  fs.mkdirSync(outputDir, { recursive: true });
  const outputPath = path.join(outputDir, "adaptive-comparison-report.json");
  fs.writeFileSync(outputPath, JSON.stringify(report, null, 2));

  console.log("\n=== ONE COMPARATIVE BACKTEST ===");
  console.log(`Markets included: ${report.marketCoverage.filter(m => m.status === "INCLUDED").length}/${report.marketCoverage.length}`);
  console.log("| Strategy | Baseline WF trades | Baseline holdout avg R | Baseline holdout PF | Auction-filtered WF trades | Filtered holdout avg R | Filtered holdout PF |");
  console.log("|---|---:|---:|---:|---:|---:|---:|");
  for (const row of report.strategies) {
    console.log(`| ${row.strategyId} | ${row.baseline.walkForwardTrades} | ${fmt(row.baseline.holdout.averageNetR)} | ${fmt(row.baseline.holdout.profitFactor)} | ${row.auctionConfirmed.walkForwardTrades} | ${fmt(row.auctionConfirmed.holdout.averageNetR)} | ${fmt(row.auctionConfirmed.holdout.profitFactor)} |`);
  }
  console.log(`| Auction Intelligence (standalone) | ${report.auctionOnly.walkForwardTrades} | ${fmt(report.auctionOnly.holdout.averageNetR)} | ${fmt(report.auctionOnly.holdout.profitFactor)} | — | — | — |`);
  console.log(`\nALL TEN baseline: forward trades=${report.allTen.baseline.walkForwardTrades}, holdout trades=${report.allTen.baseline.holdout.trades}, holdout avg net R=${fmt(report.allTen.baseline.holdout.averageNetR)}, PF=${fmt(report.allTen.baseline.holdout.profitFactor)}, status=${report.allTen.baseline.validationStatus}`);
  console.log(`ALL TEN + auction confirmation: forward trades=${report.allTen.auctionConfirmed.walkForwardTrades}, holdout trades=${report.allTen.auctionConfirmed.holdout.trades}, holdout avg net R=${fmt(report.allTen.auctionConfirmed.holdout.averageNetR)}, PF=${fmt(report.allTen.auctionConfirmed.holdout.profitFactor)}, status=${report.allTen.auctionConfirmed.validationStatus}`);
  console.log(`\nAuction standalone: forward trades=${report.auctionOnly.walkForwardTrades}, holdout trades=${report.auctionOnly.holdout.trades}, holdout avg net R=${fmt(report.auctionOnly.holdout.averageNetR)}, PF=${fmt(report.auctionOnly.holdout.profitFactor)}, status=${report.auctionOnly.validationStatus}`);
  console.log(`\nReport: ${outputPath}`);
  console.log("COMPARISON_REPORT_JSON=" + JSON.stringify({
    generatedAt: report.generatedAt,
    marketCoverage: report.marketCoverage,
    strategies: report.strategies,
    auctionOnly: report.auctionOnly,
    allTen: report.allTen,
  }));
}

main().catch(error => {
  console.error("Adaptive comparative backtest failed:", error);
  process.exitCode = 1;
});
