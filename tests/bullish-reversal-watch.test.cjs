const test = require("node:test");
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
const { evaluateBullishReversalWatch, evaluateBearishReversalWatch } = require("../lib/bullish-reversal-watch.ts");

function candles(closes, step = 4 * 60 * 60 * 1000) {
  return closes.map((close, i) => ({
    timestamp: (i + 1) * step,
    open: close * 0.999,
    high: close * 1.003,
    low: close * 0.997,
    close,
    volume: 100 + i,
  }));
}

function baseInput() {
  const fourHourCloses = Array.from({ length: 40 }, (_, i) => 100 - i * 0.4);
  const dailyCloses = Array.from({ length: 40 }, (_, i) => 150 - i * 0.8);
  return {
    fourHour: candles(fourHourCloses),
    daily: candles(dailyCloses, 24 * 60 * 60 * 1000),
    stochK: [8, 12, 18, 24],
    stochD: [10, 11, 13, 20],
  };
}

function bounceInput({ structure = false, dailyBullish = false } = {}) {
  const closes = Array.from({ length: 50 }, (_, i) => i < 40 ? 120 - i * 0.8 : 90 + (i - 40) * 1.7);
  const fourHour = candles(closes);
  if (structure) {
    fourHour[30].low = 80;
    fourHour[40].low = 85;
    fourHour[35].high = 105;
  }
  const dailyCloses = Array.from({ length: 40 }, (_, i) =>
    dailyBullish ? 100 + i * 1.5 : 150 - i * 1.5
  );
  return {
    fourHour,
    daily: candles(dailyCloses, 24 * 60 * 60 * 1000),
    stochK: [8, 12, 18, 24],
    stochD: [10, 11, 13, 20],
  };
}

test("does not treat oversold alone as a reversal", () => {
  const input = baseInput();
  input.stochK = [5, 7, 6, 4];
  input.stochD = [8, 8, 7, 6];
  const result = evaluateBullishReversalWatch(input);
  assert.equal(result.stage, "NO_SETUP");
  assert.equal(result.tradeEligible, false);
});

test("flags a momentum turn but does not call it an early bounce before EMA reclaim", () => {
  const input = baseInput();
  const result = evaluateBullishReversalWatch(input);
  assert.equal(result.stage, "REVERSAL_WATCH");
  assert.equal(result.tradeEligible, false);
  assert.match(result.evidence[0], /Stoch RSI turned upward/);
});

test("insufficient data fails closed", () => {
  const input = baseInput();
  input.daily = input.daily.slice(0, 10);
  const result = evaluateBullishReversalWatch(input);
  assert.equal(result.stage, "NO_SETUP");
  assert.equal(result.dailyBias, "UNAVAILABLE");
  assert.equal(result.tradeEligible, false);
});

test("invalid indicator values fail closed", () => {
  const input = baseInput();
  input.stochK = [5, 10, 101];
  const result = evaluateBullishReversalWatch(input);
  assert.equal(result.stage, "NO_SETUP");
  assert.match(result.warnings[0], /Invalid/);
});

test("bearish counterpart flags a downward Stoch RSI turn after an overbought reset", () => {
  const input = baseInput();
  input.fourHour = candles(Array.from({ length: 40 }, (_, i) => 80 + i * 0.4));
  input.stochK = [92, 88, 82, 76];
  input.stochD = [90, 89, 86, 80];
  const result = evaluateBearishReversalWatch(input);
  assert.equal(result.direction, "SHORT");
  assert.equal(result.stage, "REVERSAL_WATCH");
  assert.equal(result.tradeEligible, false);
  assert.match(result.evidence[0], /turned downward/);
});

test("promotes a momentum turn to EARLY_BOUNCE only after a rising 4H EMA8 reclaim", () => {
  const result = evaluateBullishReversalWatch(bounceInput());
  assert.equal(result.stage, "EARLY_BOUNCE");
  assert.equal(result.dailyBias, "BEARISH");
  assert.equal(result.tradeEligible, false);
  assert.ok(result.evidence.some(x => x.includes("reclaimed a rising EMA8")));
});

test("requires a confirmed higher low and swing-high break before structure confirmation", () => {
  const result = evaluateBullishReversalWatch(bounceInput({ structure: true }));
  assert.equal(result.stage, "STRUCTURE_CONFIRMATION");
  assert.ok(result.evidence.some(x => x.includes("higher than the previous swing low")));
  assert.ok(result.evidence.some(x => x.includes("broke above the latest confirmed swing high")));
  assert.equal(result.tradeEligible, false);
});

test("does not call a structure reversal a daily trend confirmation until completed daily EMA8/21 agrees", () => {
  const result = evaluateBullishReversalWatch(bounceInput({ structure: true, dailyBullish: true }));
  assert.equal(result.stage, "DAILY_TREND_CONFIRMED");
  assert.equal(result.dailyBias, "BULLISH");
  assert.equal(result.tradeEligible, false);
});
