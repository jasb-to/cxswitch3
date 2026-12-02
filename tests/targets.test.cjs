const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const strategy = fs.readFileSync("lib/strategy.ts", "utf8");

test("V29 uses a 5x ATR single full-position target and 2.5R", () => {
  assert.ok(strategy.includes("const TARGET_ATR_MULTIPLIER = 5;"));
  assert.match(strategy, /tp1:target,tp2:target,rr:2\.5/);
  assert.match(strategy, /signal\.tp1=target;signal\.tp2=target;signal\.rr=2\.5/);
});
