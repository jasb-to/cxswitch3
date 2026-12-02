const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const strategy = fs.readFileSync("lib/strategy.ts", "utf8");

test.skip("V28 ENTRY_1/ENTRY_2 stop uses the wider 20-bar swing or 2 ATR (superseded by V29)", () => {
  assert.ok(strategy.includes("recent=bars.slice(-20)"));
  assert.ok(strategy.includes("Math.min(low,price-2*avalue)"));
  assert.ok(strategy.includes("Math.max(high,price+2*avalue)"));
});

test.skip("V28 ENTRY_1 uses a 4 ATR TP2 objective; TP1 remains the separate 3% partial target (superseded by V29)", () => {
  assert.ok(strategy.includes("const TP2_ATR_MULTIPLIER = 4;"));
  assert.match(strategy, /const target=direction==="LONG"\?price\+TP2_ATR_MULTIPLIER\*avalue:price-TP2_ATR_MULTIPLIER\*avalue/);
  assert.ok(strategy.includes("tp2:target"));
  assert.doesNotMatch(strategy, /price\+15\*avalue|price-15\*avalue/);
});
