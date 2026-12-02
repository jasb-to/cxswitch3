const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const strategy = fs.readFileSync("lib/strategy.ts", "utf8");

test("base regime sizing remains unchanged before quarter-Kelly signal sizing", () => {
  assert.ok(strategy.includes('strength==="LOW"||state==="CHOP"?0.5:1'));
  assert.ok(strategy.includes('"BULL_HIGH"'));
  assert.ok(strategy.includes('"BULL_MED"'));
  assert.ok(strategy.includes('"BULL_LOW"'));
  assert.ok(strategy.includes('"BEAR_HIGH"'));
  assert.ok(strategy.includes('"BEAR_MED"'));
  assert.ok(strategy.includes('"BEAR_LOW"'));
  assert.ok(strategy.includes('"CHOP"'));
});

test.skip("generated signal applies half-Kelly for HIGH/MED and quarter-Kelly for LOW/CHOP (superseded by V29)", () => {
  assert.ok(strategy.includes("sizeMultiplier:0.25|0.5|1"));
  assert.ok(strategy.includes("const size=regime.sizeMultiplier===1?0.5:0.25"));
  assert.ok(strategy.includes('strength==="LOW"||state==="CHOP"?0.5:1'));
  assert.ok(strategy.includes("const MAX_LEVERAGE = 15"));
  assert.ok(strategy.includes("liquidationPrice"));
  assert.doesNotMatch(strategy, /calculateRiskSizeMultiplier/);
});
