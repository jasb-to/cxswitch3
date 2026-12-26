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

const { evaluateV30Auction } = require("../lib/v30/engine.ts");
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const start = Date.UTC(2025, 0, 1);

const daily = Array.from({ length: 120 }, (_, i) => {
  const close = 100 + i * 0.1;
  return { timestamp: start + i * DAY, open: close - 0.04, high: close + 0.2, low: close - 0.2, close, volume: 1000 };
});
const fourHour = Array.from({ length: 600 }, (_, i) => {
  const close = 100 + i * 0.01 + Math.sin(i / 4) * 0.03;
  return { timestamp: start + i * 4 * HOUR, open: close - 0.01, high: close + 0.08, low: close - 0.08, close, volume: 400 };
});
const hourly = Array.from({ length: 2400 }, (_, i) => {
  const close = 100 + i * 0.002;
  return { timestamp: start + i * HOUR, open: close - 0.01, high: close + 0.02, low: close - 0.02, close, volume: 100, takerBuyVolume: 60 };
});

test("V30 evaluates the standalone auction setup without invoking the ten-strategy engine", () => {
  const result = evaluateV30Auction({ symbol: "BTC", candles1d: daily, candles4h: fourHour, candles1h: hourly });
  assert.equal(result.version, "V30");
  assert.equal(result.strategy, "AUCTION_INTELLIGENCE");
  assert.equal(result.symbol, "BTC");
  assert.equal(result.timeframe, "1D/4H/1H");
  assert.equal(result.context.dailyBias, "LONG");
  assert.equal(result.context.pressureSource, "TAKER_BUY_VOLUME");
  assert.equal(result.context.pressureLabel, "BUYERS");
  assert.equal(result.status, "CONFIRMED");
  assert.ok(result.candidate);
  assert.equal(result.candidate.strategyId, "v30-auction-intelligence");
  assert.equal(result.candidate.rewardRisk, 1.5);
  assert.ok(result.candidate.stop < result.candidate.entry);
  assert.ok(result.candidate.target > result.candidate.entry);
});

test("V30 excludes hourly and daily candles that have not closed by the 4H signal close", () => {
  const index = fourHour.length - 1;
  const signalAt = fourHour[index].timestamp + 4 * HOUR;
  const baseline = evaluateV30Auction({ symbol: "BTC", candles1d: daily, candles4h: fourHour, candles1h: hourly }, index);
  const withUnclosed = evaluateV30Auction({
    symbol: "BTC",
    candles1d: [...daily, { timestamp: signalAt, open: 1, high: 1000, low: 1, close: 999, volume: 1 }],
    candles4h: fourHour,
    candles1h: [...hourly, { timestamp: signalAt, open: 1, high: 1000, low: 1, close: 999, volume: 1, takerBuyVolume: 1 }],
  }, index);
  assert.equal(withUnclosed.context.pressure, baseline.context.pressure);
  assert.equal(withUnclosed.context.poc, baseline.context.poc);
  assert.equal(withUnclosed.context.dailyBias, baseline.context.dailyBias);
});

test("V30 rejects an invalid signal index and has no dependencies on V29, adaptive strategies or Chronos", () => {
  assert.throws(() => evaluateV30Auction({ symbol: "BTC", candles1d: daily, candles4h: fourHour, candles1h: hourly }, 9999), /outside the 4H candle series/);
  const engine = fs.readFileSync("lib/v30/engine.ts", "utf8");
  const auction = fs.readFileSync("lib/v30/auction.ts", "utf8");
  assert.doesNotMatch(engine + auction, /from ["'][^"']*(?:lib\/strategy|adaptive\/(?:evaluate|scan|registry)|chronos|huggingface)/i);
  assert.doesNotMatch(engine + auction, /placeFutures|sendorder/i);
});
