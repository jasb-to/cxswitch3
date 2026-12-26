const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const ts = require("typescript");

require.extensions[".ts"] = (module, filename) => {
  const source = fs.readFileSync(filename, "utf8");
  const output = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  module._compile(output, filename);
};

const { assessAuctionContext, auctionConfirmsDirection, createAuctionCandidate } = require("../lib/adaptive/auction.ts");
const { runAdaptiveComparisonBacktest } = require("../lib/adaptive/comparison-backtest.ts");

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const start = Date.UTC(2025, 0, 1);
const dailyBars = (count = 120) => Array.from({ length: count }, (_, i) => {
  const close = 100 + i * 0.1;
  return { timestamp: start + i * DAY, open: close - 0.04, high: close + 0.2, low: close - 0.2, close, volume: 1000 };
});
const fourHourBars = (count = 600) => Array.from({ length: count }, (_, i) => {
  const close = 100 + i * 0.01 + Math.sin(i / 4) * 0.03;
  return { timestamp: start + i * 4 * HOUR, open: close - 0.01, high: close + 0.08, low: close - 0.08, close, volume: 400 };
});
const hourlyBars = (count = 2400) => Array.from({ length: count }, (_, i) => {
  const close = 100 + i * 0.002;
  return {
    timestamp: start + i * HOUR, open: close - 0.01, high: close + 0.02,
    low: close - 0.02, close, volume: 100, takerBuyVolume: 60,
  };
});

test("auction context uses completed daily/hourly bars and Binance taker-buy delta", () => {
  const daily = dailyBars();
  const fourHour = fourHourBars();
  const hourly = hourlyBars();
  const signalIndex = 599;
  const context = assessAuctionContext({ symbol: "BTC", candles1d: daily, candles4h: fourHour, candles1h: hourly, signalIndex });
  assert.equal(context.dailyBias, "LONG");
  assert.equal(context.pressureSource, "TAKER_BUY_VOLUME");
  assert.ok(context.pressure > 0.08);
  assert.equal(context.pressureLabel, "BUYERS");
  assert.ok(context.longConfirmed);
  assert.ok(auctionConfirmsDirection(context, "LONG"));
  assert.ok(!auctionConfirmsDirection(context, "SHORT"));

  const signalAt = fourHour[signalIndex].timestamp + 4 * HOUR;
  const withUnclosed = assessAuctionContext({
    symbol: "BTC",
    candles1d: [...daily, { timestamp: signalAt, open: 1, high: 1000, low: 1, close: 999, volume: 1 }],
    candles4h: fourHour,
    candles1h: [...hourly, { timestamp: signalAt, open: 1, high: 1000, low: 1, close: 999, volume: 1, takerBuyVolume: 1 }],
    signalIndex,
  });
  assert.equal(withUnclosed.pressure, context.pressure);
  assert.equal(withUnclosed.poc, context.poc);
  assert.equal(withUnclosed.dailyBias, context.dailyBias);
});

test("auction-only candidate has a defined 1.5R risk plan", () => {
  const context = assessAuctionContext({
    symbol: "BTC", candles1d: dailyBars(), candles4h: fourHourBars(),
    candles1h: hourlyBars(), signalIndex: 599,
  });
  const candidate = createAuctionCandidate({ symbol: "BTC", candles4h: fourHourBars(), signalIndex: 599, context });
  assert.ok(candidate);
  assert.equal(candidate.strategyId, "auction-intelligence");
  assert.equal(candidate.rewardRisk, 1.5);
  assert.ok(candidate.stop < candidate.entry && candidate.target > candidate.entry);
});

test("one comparative run reports all ten baseline families plus auction-only and overlay results", () => {
  const daily = dailyBars(120);
  const fourHour = fourHourBars(600);
  const hourly = hourlyBars(2400);
  const report = runAdaptiveComparisonBacktest({
    markets: [{ symbol: "BTC", candles1d: daily, candles4h: fourHour, candles1h: hourly }],
    generatedAt: 123,
  });
  assert.equal(report.generatedAt, 123);
  assert.equal(report.strategies.length, 10);
  assert.ok(report.auctionOnly.walkForwardTrades > 0);
  assert.equal(report.timeframes.join(","), "1D,4H,1H");
  assert.match(report.orderFlow, /taker-buy/);
  assert.ok(report.allTen.baseline);
  assert.ok(report.allTen.auctionConfirmed);
  assert.match(report.positionPolicy, /one open position/);
  assert.match(report.aggregationBasis, /not a capital-weighted portfolio/);
  assert.equal(report.marketResults.length, 1);
  assert.equal(report.marketResults[0].strategies.length, 10);
  assert.equal(report.marketResults[0].symbol, "BTC");
  assert.ok(report.strategies.every(row => row.baseline.walkForwardFolds.length === 4));
});


test("comparison rejects non-contiguous candle histories rather than treating gaps as adjacent bars", () => {
  const daily = dailyBars(120);
  const fourHour = fourHourBars(600);
  const hourly = hourlyBars(2400);
  const broken = [...fourHour];
  broken.splice(300, 1);
  assert.throws(() => runAdaptiveComparisonBacktest({
    markets: [{ symbol: "BTC", candles1d: daily, candles4h: broken, candles1h: hourly }],
  }), /No market has the minimum aligned history/);
});
