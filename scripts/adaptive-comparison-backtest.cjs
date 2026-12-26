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

const API = "https://api.kraken.com/0/public/OHLC";
const HISTORY_DAYS = 120;
const PAGE_LIMIT = 720;
const INTERVALS = { "1D": 1440, "4H": 240, "1H": 60 };
const SYMBOLS = [
  "BTC", "DOGE", "ETH", "HYPE", "LIGHTER", "LINK",
  "NEAR", "SOL", "SUI", "VIRTUAL", "ZEC",
];
const PAIRS = {
  BTC: "XBTUSD", DOGE: "DOGEUSD", ETH: "ETHUSD", HYPE: "HYPEUSD",
  LIGHTER: "LIGHTERUSD", LINK: "LINKUSD", NEAR: "NEARUSD", SOL: "SOLUSD",
  SUI: "SUIUSD", VIRTUAL: "VIRTUALUSD", ZEC: "ZECUSD",
};
let lastRequestAt = 0;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function fetchHistory(pair, intervalMinutes, startSeconds, nowMs) {
  const intervalMs = intervalMinutes * 60_000;
  let cursor = startSeconds;
  const byTimestamp = new Map();
  let previousLastOpen = 0;
  for (let page = 0; page < 10; page++) {
    const wait = Math.max(0, 350 - (Date.now() - lastRequestAt));
    if (wait) await sleep(wait);
    const url = new URL(API);
    url.searchParams.set("pair", pair);
    url.searchParams.set("interval", String(intervalMinutes));
    url.searchParams.set("since", String(cursor));
    const response = await fetch(url, { signal: AbortSignal.timeout(20_000) });
    lastRequestAt = Date.now();
    if (!response.ok) throw new Error(`Kraken HTTP ${response.status} for ${pair} ${intervalMinutes}m`);
    const payload = await response.json();
    if (payload.error?.length) throw new Error(payload.error.join(", "));
    const result = payload.result ?? {};
    const resultKey = Object.keys(result).find(key => key !== "last");
    const rows = resultKey ? result[resultKey] : [];
    if (!Array.isArray(rows) || rows.length === 0) break;
    let pageLastOpen = previousLastOpen;
    for (const row of rows) {
      const timestamp = Number(row[0]) * 1000;
      pageLastOpen = Math.max(pageLastOpen, timestamp);
      if (!Number.isFinite(timestamp) || timestamp < startSeconds * 1000 || timestamp + intervalMs > nowMs) continue;
      byTimestamp.set(timestamp, {
        timestamp, open: Number(row[1]), high: Number(row[2]), low: Number(row[3]),
        close: Number(row[4]), volume: Number(row[6]),
      });
    }
    const nextCursor = Number(result.last);
    if (!Number.isFinite(nextCursor) || nextCursor <= cursor || pageLastOpen <= previousLastOpen) break;
    previousLastOpen = pageLastOpen;
    cursor = nextCursor;
    if (rows.length < PAGE_LIMIT || cursor * 1000 >= nowMs - intervalMs) break;
  }
  return [...byTimestamp.values()].sort((a, b) => a.timestamp - b.timestamp);
}

function validCandle(c) {
  return [c.timestamp, c.open, c.high, c.low, c.close, c.volume].every(Number.isFinite) &&
    c.timestamp > 0 && c.open > 0 && c.low > 0 && c.high >= Math.max(c.open, c.close) &&
    c.low <= Math.min(c.open, c.close) && c.volume >= 0;
}

async function loadMarket(symbol, nowMs, startSeconds) {
  const pair = PAIRS[symbol];
  try {
    const daily = await fetchHistory(pair, INTERVALS["1D"], startSeconds, nowMs);
    const fourHour = await fetchHistory(pair, INTERVALS["4H"], startSeconds, nowMs);
    const hourly = await fetchHistory(pair, INTERVALS["1H"], startSeconds, nowMs);
    const commonStart = Math.max(daily[0]?.timestamp ?? Infinity, fourHour[0]?.timestamp ?? Infinity, hourly[0]?.timestamp ?? Infinity);
    const market = {
      symbol,
      candles1d: daily.filter(c => c.timestamp >= commonStart),
      candles4h: fourHour.filter(c => c.timestamp >= commonStart),
      candles1h: hourly.filter(c => c.timestamp >= commonStart),
    };
    const all = [...market.candles1d, ...market.candles4h, ...market.candles1h];
    if (all.some(c => !validCandle(c))) throw new Error("Invalid OHLCV row received.");
    return market;
  } catch (error) {
    return { symbol, candles1d: [], candles4h: [], candles1h: [], fetchError: String(error) };
  }
}

const fmt = value => value == null ? "—" : Number(value).toFixed(2);
const compact = row => ({
  trades: row.trades,
  wins: row.wins,
  winRate: row.winRate == null ? null : Number((row.winRate * 100).toFixed(1)),
  averageNetR: row.averageNetR == null ? null : Number(row.averageNetR.toFixed(3)),
  profitFactor: row.profitFactor == null ? null : Number(row.profitFactor.toFixed(3)),
  maxDrawdownR: row.maxDrawdownR == null ? null : Number(row.maxDrawdownR.toFixed(2)),
});

async function main() {
  const now = Date.now();
  const startSeconds = Math.floor((now - HISTORY_DAYS * 24 * 60 * 60 * 1000) / 1000);
  console.log(`Fetching up to ${HISTORY_DAYS} days of closed Kraken spot OHLCV for ${SYMBOLS.length} markets...`);
  const markets = [];
  for (const symbol of SYMBOLS) {
    const market = await loadMarket(symbol, now, startSeconds);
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
    strategies: report.strategies.map(row => ({
      strategyId: row.strategyId, baseline: row.baseline, auctionConfirmed: row.auctionConfirmed,
    })),
    auctionOnly: report.auctionOnly,
    allTen: report.allTen,
  }));
}

main().catch(error => {
  console.error("Adaptive comparative backtest failed:", error);
  process.exitCode = 1;
});
