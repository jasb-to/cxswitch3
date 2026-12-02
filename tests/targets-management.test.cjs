const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const ts = require("typescript");
require.extensions[".ts"] = (module, filename) => {
  const source = fs.readFileSync(filename, "utf8");
  const output = ts.transpileModule(source, { fileName: filename, compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText;
  module._compile(output, filename);
};
const strategy = require("../lib/strategy.ts");
const FOUR_HOURS = 4 * 60 * 60 * 1000;
function candlesFromCloses(closes, range = 0.5) {
  const candles = [];
  let previous = closes[0];
  for (let i = 0; i < closes.length; i++) {
    const close = closes[i];
    candles.push({ timestamp: i * FOUR_HOURS, open: previous, high: Math.max(previous, close) + range, low: Math.min(previous, close) - range, close, volume: 1 });
    previous = close;
  }
  candles.push({ timestamp: closes.length * FOUR_HOURS, open: previous, high: previous + range, low: previous - range, close: previous, volume: 1 });
  return candles;
}
const signal = (direction, overrides = {}) => ({ pair: "TEST", direction, entry: 100, stop: direction === "LONG" ? 90 : 110, tp1: direction === "LONG" ? 200 : 1, tp2: direction === "LONG" ? 200 : 1, timestamp: Date.now(), ...overrides });

test("LONG hard stop exits immediately", () => {
  const c = candlesFromCloses(Array.from({ length: 30 }, (_, i) => 100 + i * 0.1));
  assert.equal(strategy.shouldHold(signal("LONG"), c, 90).reason, "sl_hit");
});
test("SHORT hard stop exits immediately", () => {
  const c = candlesFromCloses(Array.from({ length: 30 }, (_, i) => 100 - i * 0.1));
  assert.equal(strategy.shouldHold(signal("SHORT"), c, 110).reason, "sl_hit");
});
test("LONG single target hit exits", () => {
  const c = candlesFromCloses(Array.from({ length: 30 }, (_, i) => 100 + i * 0.1));
  assert.equal(strategy.shouldHold(signal("LONG", { tp1: 101.5, tp2: 101.5 }), c, 101.5).reason, "tp_hit");
});
test("SHORT single target hit exits", () => {
  const c = candlesFromCloses(Array.from({ length: 30 }, (_, i) => 100 - i * 0.1));
  assert.equal(strategy.shouldHold(signal("SHORT", { tp1: 98.5, tp2: 98.5 }), c, 98.5).reason, "tp_hit");
});
test("Chandelier trailing stop logic is absent", () => {
  const source = fs.readFileSync(require.resolve("../lib/strategy.ts"), "utf8");
  assert.doesNotMatch(source, /chandelier_trailing_stop|chandelier_stop_update|highest high \/ lowest low/);
});


test.skip("4H EMA5/13 misalignment exits an unprofitable LONG and SHORT immediately (superseded by V29)", () => {
  const falling = candlesFromCloses(Array.from({ length: 30 }, (_, i) => 130 - i));
  const rising = candlesFromCloses(Array.from({ length: 30 }, (_, i) => 70 + i));
  const oldEntry = Date.now() - 2 * FOUR_HOURS;
  const longExit = strategy.shouldHold(signal("LONG", { timestamp: oldEntry }), falling, 99);
  const shortExit = strategy.shouldHold(signal("SHORT", { timestamp: oldEntry }), rising, 101);
  assert.equal(longExit.shouldHold, false);
  assert.equal(longExit.reason, "4h_ema5_13_misaligned_unprofitable_exit");
  assert.equal(shortExit.shouldHold, false);
  assert.equal(shortExit.reason, "4h_ema5_13_misaligned_unprofitable_exit");
});

test.skip("4H EMA5/13 misalignment gets a two-candle grace period for fresh entries (superseded by V29)", () => {
  const falling = candlesFromCloses(Array.from({ length: 30 }, (_, i) => 130 - i));
  const rising = candlesFromCloses(Array.from({ length: 30 }, (_, i) => 70 + i));
  const now = Date.now();
  const longGrace = strategy.shouldHold(signal("LONG", { timestamp: now }), falling, 99, now);
  const shortGrace = strategy.shouldHold(signal("SHORT", { timestamp: now }), rising, 101, now);
  assert.equal(longGrace.shouldHold, true);
  assert.equal(shortGrace.shouldHold, true);
  assert.equal(longGrace.reason, "4h_momentum_and_daily_macro_valid");
  assert.equal(shortGrace.reason, "4h_momentum_and_daily_macro_valid");
});

test.skip("4H EMA5/13 misalignment exit resumes at two completed 4H candles (superseded by V29)", () => {
  const falling = candlesFromCloses(Array.from({ length: 30 }, (_, i) => 130 - i));
  const now = Date.now();
  const atBoundary = strategy.shouldHold(signal("LONG", { timestamp: now - 2 * FOUR_HOURS }), falling, 99, now);
  assert.equal(atBoundary.shouldHold, false);
  assert.equal(atBoundary.reason, "4h_ema5_13_misaligned_unprofitable_exit");
});

test.skip("4H EMA5/13 misalignment keeps a profitable trade open at its original stop (superseded by V29)", () => {
  const falling = candlesFromCloses(Array.from({ length: 30 }, (_, i) => 130 - i));
  const result = strategy.shouldHold(signal("LONG"), falling, 101);
  assert.equal(result.shouldHold, true);
  assert.equal(result.newStop, undefined);
  assert.equal(result.reason, "4h_ema5_13_misaligned_profitable_hold");
});

function dailyCandlesFromCloses(closes) {
  return closes.map((close, i) => ({ timestamp: i * 24 * 60 * 60 * 1000, open: close, high: close + 1, low: close - 1, close, volume: 1 }));
}

test("dual daily trends agree in established trends but fast bias requires price and slope confirmation", () => {
  const rising = dailyCandlesFromCloses(Array.from({ length: 40 }, (_, i) => 100 + i));
  const falling = dailyCandlesFromCloses(Array.from({ length: 40 }, (_, i) => 200 - i));
  assert.equal(strategy.trend1DMacro(rising).direction, "LONG");
  assert.equal(strategy.trend1DFast(rising).direction, "LONG");
  assert.equal(strategy.trend1DMacro(falling).direction, "SHORT");
  assert.equal(strategy.trend1DFast(falling).direction, "SHORT");
  const fast = strategy.trend1DFast(rising);
  assert.equal(fast.priceAboveEma5, true);
  assert.equal(fast.slopeUp, true);
});
