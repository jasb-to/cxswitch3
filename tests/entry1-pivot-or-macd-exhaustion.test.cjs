const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const ts = require("typescript");

require.extensions[".ts"] = (module, filename) => {
  const source = fs.readFileSync(filename, "utf8");
  const output = ts.transpileModule(source, {
    fileName: filename,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText;
  module._compile(output, filename);
};

const strategy = require("../lib/strategy.ts");

const previousDay = {
  timestamp: Date.UTC(2026, 11, 6),
  open: 100,
  high: 110,
  low: 90,
  close: 100,
  volume: 1,
};

test("daily floor pivots use the previous completed daily candle", () => {
  const pivots = strategy.calculateDailyPivots(previousDay);
  assert.deepEqual(pivots, { P: 100, R1: 110, R2: 120, S1: 90, S2: 80 });
});

test("SHORT pivot trigger accepts a red rejection close below a touched resistance", () => {
  const pivots = strategy.calculateDailyPivots(previousDay);
  const candle = { ...previousDay, open: 99.9, high: 100.1, low: 98.8, close: 99.5 };
  assert.equal(strategy.findShortPivotRejectionLevel(candle, pivots), 100);
});

test("SHORT pivot trigger accepts a green candle only when its upper wick is at least 35%", () => {
  const pivots = strategy.calculateDailyPivots(previousDay);
  const candle = { ...previousDay, open: 99.0, high: 100.1, low: 98.0, close: 99.1 };
  assert.equal(strategy.findShortPivotRejectionLevel(candle, pivots), 100);
});

test("SHORT pivot trigger rejects candles without a close below resistance or outside 0.25% wick proximity", () => {
  const pivots = strategy.calculateDailyPivots(previousDay);
  const closesAbove = { ...previousDay, open: 99.5, high: 100.1, low: 98.8, close: 100.05 };
  const wickTooFar = { ...previousDay, open: 100.3, high: 100.5, low: 99.0, close: 99.5 };
  assert.equal(strategy.findShortPivotRejectionLevel(closesAbove, pivots), null);
  assert.equal(strategy.findShortPivotRejectionLevel(wickTooFar, pivots), null);
});

test("LONG pivot trigger accepts a green support bounce close above support", () => {
  const pivots = strategy.calculateDailyPivots(previousDay);
  const candle = { ...previousDay, open: 90.1, high: 91.2, low: 89.9, close: 90.5 };
  assert.equal(strategy.findLongPivotRejectionLevel(candle, pivots), 90);
});

test("SHORT MACD exhaustion is positive histogram contraction or a fresh negative cross", () => {
  assert.equal(strategy.hasShortMacdExhaustion(1, 2), true);
  assert.equal(strategy.hasShortMacdExhaustion(2, 1), false);
  assert.equal(strategy.hasShortMacdExhaustion(-0.1, 0.1), true);
  assert.equal(strategy.hasShortMacdExhaustion(-0.2, -0.1), false);
});

test("LONG MACD exhaustion is negative histogram contraction or a fresh positive cross", () => {
  assert.equal(strategy.hasLongMacdExhaustion(-1, -2), true);
  assert.equal(strategy.hasLongMacdExhaustion(-2, -1), false);
  assert.equal(strategy.hasLongMacdExhaustion(0.1, -0.1), true);
  assert.equal(strategy.hasLongMacdExhaustion(0.2, 0.1), false);
});

test("MACD histogram uses the current and previous closed 4H observations", () => {
  const closes = Array.from({ length: 60 }, (_, index) => 100 + index * 0.2);
  const result = strategy.calculateMacdHistogram(closes);
  assert.ok(result);
  assert.ok(Number.isFinite(result.current));
  assert.ok(Number.isFinite(result.previous));
  assert.equal(strategy.calculateMacdHistogram(closes.slice(0, 34)), null);
});

test("ENTRY_1 structural gate is an OR and retains the existing Stoch slope in both paths", () => {
  const source = fs.readFileSync("lib/strategy.ts", "utf8");
  const evaluate = source.slice(
    source.indexOf("export function evaluateGates"),
    source.indexOf("export function generateSignal"),
  );
  const generate = source.slice(
    source.indexOf("export function generateSignal"),
    source.indexOf("/** Reprice a candidate"),
  );
  assert.match(source, /const shortReady = shortPivotLevel !== null \|\| shortMacdExhaustion/);
  assert.match(source, /const longReady = longPivotLevel !== null \|\| longMacdExhaustion/);
  assert.match(evaluate, /extreme&&stochTurning&&structuralReady/);
  assert.match(generate, /!direction\|\|!extreme\|\|!stochTurning\|\|!structuralReady\|\|activePairPosition/);\n  assert.doesNotMatch(generate, /!nearTrendline/);
  assert.match(generate, /isStochSlopeAligned\(direction,st\.k,previousSt\.k\)/);
  assert.match(generate, /structuralTrigger/);
  const fill = source.slice(source.indexOf("/** Reprice a candidate"), source.indexOf("// Display-only trendline"));
  assert.match(fill, /signal\.entry1Trigger/);
});
