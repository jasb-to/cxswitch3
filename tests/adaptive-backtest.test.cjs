const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const ts = require("typescript");
function loadModule() {
  const source = fs.readFileSync("lib/adaptive/backtest.ts", "utf8");
  const output = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const loaded = { exports: {} };
  const localRequire = specifier => specifier === "./evaluate"
    ? { evaluateAdaptiveStrategies: () => ({ candidates: [] }) } : require(specifier);
  new Function("require", "module", "exports", output)(localRequire, loaded, loaded.exports);
  return loaded.exports;
}
const candle = (timestamp, values = {}) => ({ timestamp, open: 100, high: 101, low: 99, close: 100, volume: 100, ...values });
const candidate = (direction = "LONG") => ({
  id: "momentum-indicators:BTC:4H:" + direction + ":1", strategyId: "momentum-indicators",
  symbol: "BTC", timeframe: "4H", direction, regime: "TRENDING_UP",
  setupDetected: true, confirmationDetected: true, entry: 100,
  stop: direction === "LONG" ? 95 : 105, target: direction === "LONG" ? 110 : 90,
  rewardRisk: 2, evidence: [], detectedAt: 1, entryCandleAt: 1,
});
test("paper execution enters at next candle open and deducts two-sided costs", () => {
  const { simulateAdaptiveCandidate } = loadModule();
  const trade = simulateAdaptiveCandidate(candidate(), [candle(1), candle(2, { open: 100, high: 111, low: 99, close: 109 })], 0, 1);
  assert.ok(trade); assert.equal(trade.entryAt, 2); assert.ok(trade.entryPrice > 100);
  assert.equal(trade.exitReason, "TARGET"); assert.ok(trade.exitPrice < 110);
  assert.ok(trade.feesR > 0); assert.ok(trade.netR < trade.grossR);
});
test("same-candle stop and target ambiguity resolves conservatively to stop", () => {
  const { simulateAdaptiveCandidate } = loadModule();
  const trade = simulateAdaptiveCandidate(candidate(), [candle(1), candle(2, { open: 100, high: 111, low: 94, close: 105 })], 0, 1);
  assert.equal(trade.exitReason, "STOP"); assert.ok(trade.netR < -1);
});
test("a gap beyond the stop or target before entry invalidates the setup", () => {
  const { simulateAdaptiveCandidate } = loadModule();
  assert.equal(simulateAdaptiveCandidate(candidate(), [candle(1), candle(2, { open: 94, high: 97, low: 93, close: 95 })], 0, 1), null);
  assert.equal(simulateAdaptiveCandidate(candidate(), [candle(1), candle(2, { open: 111, high: 113, low: 109, close: 112 })], 0, 1), null);
});
test("short-side slippage is adverse on entry and exit", () => {
  const { simulateAdaptiveCandidate } = loadModule();
  const trade = simulateAdaptiveCandidate(candidate("SHORT"), [candle(1), candle(2, { open: 100, high: 101, low: 89, close: 91 })], 0, 1);
  assert.ok(trade.entryPrice < 100); assert.equal(trade.exitReason, "TARGET"); assert.ok(trade.exitPrice > 90);
});
test("chronological validator rejects insufficient or malformed data", () => {
  const { runAdaptiveWalkForward } = loadModule();
  assert.throws(() => runAdaptiveWalkForward({ symbol: "BTC", timeframe: "4H", candles: [] }), /200 closed candles/);
  const malformed = Array.from({ length: 200 }, (_, i) => candle(i + 1));
  malformed[90].timestamp = malformed[89].timestamp;
  assert.throws(() => runAdaptiveWalkForward({ symbol: "BTC", timeframe: "4H", candles: malformed }), /Invalid or non-chronological/);
  const outOfOrder = Array.from({ length: 200 }, (_, i) => candle(i + 1));
  [outOfOrder[80], outOfOrder[81]] = [outOfOrder[81], outOfOrder[80]];
  assert.throws(() => runAdaptiveWalkForward({ symbol: "BTC", timeframe: "4H", candles: outOfOrder }), /Invalid or non-chronological/);
});

test("walk-forward report uses chronological 60/20/20 partitions and never promotes without samples", () => {
  const { runAdaptiveWalkForward } = loadModule();
  const candles = Array.from({ length: 200 }, (_, i) => candle(1_700_000_000_000 + i * 14_400_000));
  const report = runAdaptiveWalkForward({ symbol: "BTC", timeframe: "4H", candles, generatedAt: 123 });
  assert.equal(report.generatedAt, 123);
  assert.equal(report.split.developmentEndIndex, 120);
  assert.equal(report.split.walkForwardStartIndex, 120);
  assert.equal(report.split.holdoutStartIndex, 160);
  assert.equal(report.split.foldCount, 4);
  assert.equal(report.strategies.length, 10);
  assert.ok(report.strategies.every(row => row.validationStatus === "INSUFFICIENT_DATA"));
  assert.ok(report.strategies.every(row => row.walkForwardFolds.length === 4));
});
