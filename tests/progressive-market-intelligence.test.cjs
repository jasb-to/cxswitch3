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

const { evaluateProgressiveMarketIntelligence, resolveClosed4hBarTimestamp } = require("../lib/progressive-market-intelligence.ts");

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

test("trendline proximity starts bearish pressure before a formal break", () => {
  const result = evaluateProgressiveMarketIntelligence({
    asset: { dailyDirection: "SHORT", trendlineDistancePct: 0.45, fourHourMomentumPct: -0.1 },
    macro: { regime: "MIXED" }
  });
  assert.equal(result.direction, "BEARISH");
  assert.equal(result.stage, "WATCH");
  assert.ok(result.bearishEvidence.includes("trendline_pressure"));
});

test("a failed resistance retest adds bearish evidence without waiting for another indicator", () => {
  const result = evaluateProgressiveMarketIntelligence({
    asset: { currentPrice: 99, dailyDirection: "SHORT" },
    macro: { regime: "MIXED" },
    previous: [
      { asset_context: { currentPrice: 101, nearestResistance: 110 }, macro_context: { regime: "MIXED" } },
      { asset_context: { currentPrice: 99, nearestResistance: 100 }, macro_context: { regime: "MIXED" } }
    ]
  });
  assert.equal(result.direction, "BEARISH");
  assert.ok(result.bearishEvidence.includes("failed_resistance_retest"));
});

test("repeated scans of the same closed 4H candle do not manufacture persistence", () => {
  const previous = Array.from({ length: 4 }, () => ({
    asset_context: { latestCandleTimestamp: 123456, dailyCondition: "DETERIORATING", fourHourMomentumPct: -0.8 },
    macro_context: { regime: "MIXED" }
  }));
  const result = evaluateProgressiveMarketIntelligence({
    asset: { dailyCondition: "DETERIORATING", fourHourMomentumPct: -0.8, latestCandleTimestamp: 123456 },
    macro: { regime: "MIXED" },
    previous
  });
  assert.equal(result.bearishScore, 3);
});

test("a resistance break is detected as soon as price clears the prior level", () => {
  const result = evaluateProgressiveMarketIntelligence({
    asset: { currentPrice: 102, dailyDirection: "LONG" },
    macro: { regime: "MIXED" },
    previous: [{ asset_context: { currentPrice: 99, nearestResistance: 100 }, macro_context: { regime: "MIXED" } }]
  });
  assert.equal(result.direction, "BULLISH");
  assert.ok(result.bullishEvidence.includes("resistance_break"));
});

test("evidence fading is compared with the latest distinct 4H bar, not the entire history", () => {
  const result = evaluateProgressiveMarketIntelligence({
    asset: { dailyCondition: "STABLE" },
    macro: { regime: "MIXED" },
    previous: [
      { asset_context: { latestCandleTimestamp: 300, dailyCondition: "STABLE" }, macro_context: { regime: "MIXED" } },
      { asset_context: { latestCandleTimestamp: 200, lowerHighsLowerLows: true }, macro_context: { regime: "MIXED" } }
    ]
  });
  assert.ok(!result.evidenceChanges.includes("FADED: BEARISH structure"));
});
test("directional evidence changes are shown when momentum flips sides", () => {
  const result = evaluateProgressiveMarketIntelligence({
    asset: { fourHourMomentumPct: 0.8 },
    macro: { regime: "MIXED" },
    previous: [{ asset_context: { latestCandleTimestamp: 300, fourHourMomentumPct: -0.8 }, macro_context: { regime: "MIXED" } }]
  });
  assert.ok(result.evidenceChanges.includes("NEW: BULLISH momentum"));
  assert.ok(result.evidenceChanges.includes("FADED: BEARISH momentum"));
});

test("a family absent on the latest closed bar is marked as faded", () => {
  const result = evaluateProgressiveMarketIntelligence({
    asset: { dailyCondition: "STABLE" },
    macro: { regime: "MIXED" },
    previous: [
      { asset_context: { latestCandleTimestamp: 300, lowerHighsLowerLows: true }, macro_context: { regime: "MIXED" } },
      { asset_context: { latestCandleTimestamp: 200, lowerHighsLowerLows: true }, macro_context: { regime: "MIXED" } }
    ]
  });
  assert.ok(result.evidenceChanges.includes("FADED: BEARISH structure"));
});

test("legacy observation timestamps resolve to the preceding closed UTC 4H candle", () => {
  assert.equal(resolveClosed4hBarTimestamp(null, "2026-12-29T14:50:00.000Z"), Date.UTC(2026, 11, 29, 8));
  assert.equal(resolveClosed4hBarTimestamp(null, "2026-12-29T16:10:00.000Z"), Date.UTC(2026, 11, 29, 12));
  assert.equal(resolveClosed4hBarTimestamp(123456, "2026-12-29T14:50:00.000Z"), 123456);
});
