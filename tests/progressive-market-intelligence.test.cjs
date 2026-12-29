const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const ts = require("typescript");

require.extensions[".ts"] = (module, filename) => {
  const source = fs.readFileSync(filename, "utf8");
  const output = ts.transpileModule(source, {
    fileName: filename,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  }).outputText;
  module._compile(output, filename);
};

const { evaluateProgressiveMarketIntelligence } = require("../lib/progressive-market-intelligence.ts");

test("early bearish pressure can reach WATCH before a structure break", () => {
  const result = evaluateProgressiveMarketIntelligence({
    asset: { dailyCondition: "DETERIORATING", developingDailyDirection: "LONG", fourHourMomentumPct: -0.8, latestCandleDirection: "BEARISH" },
    macro: { regime: "MIXED" },
    observedAt: "2026-12-29T14:00:00.000Z"
  });
  assert.equal(result.direction, "BEARISH");
  assert.equal(result.stage, "DEVELOPING");
  assert.ok(result.bearishScore >= 3);
});

test("persistent independent evidence strengthens an assessment", () => {
  const previous = Array.from({ length: 3 }, () => ({
    asset_context: { dailyCondition: "DETERIORATING", fourHourMomentumPct: -0.8, lowerHighsLowerLows: true },
    macro_context: { regime: "RISK_OFF" }
  }));
  const result = evaluateProgressiveMarketIntelligence({
    asset: { dailyCondition: "DETERIORATING", fourHourMomentumPct: -0.8, lowerHighsLowerLows: true },
    macro: { regime: "RISK_OFF" },
    previous
  });
  assert.equal(result.stage, "CONFIRMED");
  assert.ok(result.bearishScore > 5);
});

test("one bullish asset is not automatically suppressed by bearish macro context", () => {
  const result = evaluateProgressiveMarketIntelligence({
    asset: { dailyCondition: "IMPROVING", fourHourMomentumPct: 1.1, latestCandleDirection: "BULLISH", lowerHighsLowerLows: false },
    macro: { regime: "RISK_OFF" }
  });
  assert.equal(result.direction, "BULLISH");
  assert.equal(result.stage, "DEVELOPING");
});

test("conflicting evidence remains mixed rather than forcing a direction", () => {
  const result = evaluateProgressiveMarketIntelligence({
    asset: { dailyCondition: "STABLE", fourHourMomentumPct: 0.3 },
    macro: { regime: "RISK_OFF" }
  });
  assert.equal(result.direction, "MIXED");
  assert.equal(result.stage, "NEUTRAL");
});

test("bullish higher-high and higher-low structure contributes independent evidence", () => {
  const result = evaluateProgressiveMarketIntelligence({
    asset: { higherHighsHigherLows: true, fourHourMomentumPct: 0.5 },
    macro: { regime: "RISK_ON" }
  });
  assert.equal(result.direction, "BULLISH");
  assert.equal(result.bullishScore, 4.5);
  assert.equal(result.stage, "DEVELOPING");
});
