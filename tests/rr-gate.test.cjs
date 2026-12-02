const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const source = fs.readFileSync("lib/strategy.ts", "utf8");
const entry = source.slice(source.indexOf("export function generateSignal("), source.indexOf("/** Reprice a candidate"));

test("V29 fixed target is 5x ATR with a 2.5R reward-to-risk ratio", () => {
  assert.ok(source.includes("const TARGET_ATR_MULTIPLIER = 5;"));
  assert.match(entry, /tp1:target,tp2:target,rr:2\.5/);
  assert.match(entry, /price\+TARGET_ATR_MULTIPLIER\*volatility/);
  assert.match(entry, /price-TARGET_ATR_MULTIPLIER\*volatility/);
  assert.doesNotMatch(entry, /MIN_RR|originalRr/);
});
