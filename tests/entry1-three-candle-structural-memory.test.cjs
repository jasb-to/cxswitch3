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

const shortReject = {
  ...previousDay, open: 99.9, high: 100.1, low: 98.8, close: 99.5,
};
const longReject = {
  ...previousDay, open: 90.1, high: 91.2, low: 89.9, close: 90.5,
};

test("daily floor pivots use the previous completed daily candle", () => {
  assert.deepEqual(strategy.calculateDailyPivots(previousDay), {
    P: 100, R1: 110, R2: 120, S1: 90, S2: 80,
  });
});

test("SHORT rejection two candles ago remains valid when later closes stay below its level", () => {
  const pivots = strategy.calculateDailyPivots(previousDay);
  const candles = [shortReject, { ...previousDay, close: 99.2 }, { ...previousDay, close: 99.4 }];
  assert.equal(strategy.evaluateRecentPivotRejection(candles, pivots, "SHORT"), true);
});

test("SHORT rejection two candles ago is invalidated by the t-1 close above its level", () => {
  const pivots = strategy.calculateDailyPivots(previousDay);
  const candles = [shortReject, { ...previousDay, open: 99.8, high: 101, low: 99, close: 100.2 }, { ...previousDay, open: 99.8, high: 101, low: 99, close: 99.4 }];
  assert.equal(strategy.evaluateRecentPivotRejection(candles, pivots, "SHORT"), false);
});

test("SHORT rejection two candles ago is invalidated by the current t close above its level", () => {
  const pivots = strategy.calculateDailyPivots(previousDay);
  const candles = [shortReject, { ...previousDay, open: 99.8, high: 101, low: 99, close: 99.2 }, { ...previousDay, open: 99.8, high: 101, low: 99, close: 100.2 }];
  assert.equal(strategy.evaluateRecentPivotRejection(candles, pivots, "SHORT"), false);
});

test("LONG rejection two candles ago remains valid when later closes stay above its level", () => {
  const pivots = strategy.calculateDailyPivots(previousDay);
  const candles = [longReject, { ...previousDay, close: 90.8 }, { ...previousDay, close: 90.4 }];
  assert.equal(strategy.evaluateRecentPivotRejection(candles, pivots, "LONG"), true);
});

test("LONG rejection two candles ago is invalidated by the t-1 close below its level", () => {
  const pivots = strategy.calculateDailyPivots(previousDay);
  const candles = [longReject, { ...previousDay, close: 89.8 }, { ...previousDay, close: 90.4 }];
  assert.equal(strategy.evaluateRecentPivotRejection(candles, pivots, "LONG"), false);
});

test("LONG rejection two candles ago is invalidated by the current t close below its level", () => {
  const pivots = strategy.calculateDailyPivots(previousDay);
  const candles = [longReject, { ...previousDay, close: 90.8 }, { ...previousDay, close: 89.8 }];
  assert.equal(strategy.evaluateRecentPivotRejection(candles, pivots, "LONG"), false);
});

test("pivot rejection memory only inspects the current candle and two prior candles", () => {
  const pivots = strategy.calculateDailyPivots(previousDay);
  const oldReject = { ...shortReject, timestamp: 1 };
  const latest = Array.from({ length: 3 }, (_, i) => ({
    ...previousDay, timestamp: i + 2, open: 99, high: 99.5, low: 98.5, close: 99.2,
  }));
  assert.equal(strategy.evaluateRecentPivotRejection([oldReject, ...latest], pivots, "SHORT"), false);
});

test("MACD exhaustion memory returns directional booleans and checks three closed-candle endpoints", () => {
  const closes = Array.from({ length: 60 }, (_, index) =>
    index < 42 ? 100 + index * 0.5 : 121 - (index - 42) * 0.15
  );
  const candles = closes.map((close, index) => ({
    timestamp: index, open: close, high: close + 1, low: close - 1, close, volume: 1,
  }));
  const result = strategy.evaluateRecentMacdExhaustion(candles);
  assert.equal(typeof result.short, "boolean");
  assert.equal(typeof result.long, "boolean");

  const expected = { short: false, long: false };
  for (let i = candles.length - 3; i < candles.length; i++) {
    const histogram = strategy.calculateMacdHistogram(candles.slice(0, i + 1).map(c => c.close));
    if (!histogram) continue;
    expected.short ||= strategy.hasShortMacdExhaustion(histogram.current, histogram.previous);
    expected.long ||= strategy.hasLongMacdExhaustion(histogram.current, histogram.previous);
  }
  assert.deepEqual(result, expected);
});

test("current candle Stoch slope remains the only Stoch trigger; structural memory is separate", () => {
  const source = fs.readFileSync("lib/strategy.ts", "utf8");
  const generate = source.slice(source.indexOf("export function generateSignal"), source.indexOf("/** Reprice a candidate"));
  assert.match(generate, /isStochSlopeAligned\(direction, st\.k, previousSt\.k\)/);
  assert.match(generate, /!direction \|\| !extreme \|\| !stochTurning \|\| !structuralReady/);
  assert.match(generate, /3-candle structural memory/);
});
