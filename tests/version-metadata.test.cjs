const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");

test("system metadata identifies the V29 strategy and its 5x ATR / 2.5R target", () => {
  const source = fs.readFileSync("lib/version.ts", "utf8");
  const strategy = fs.readFileSync("lib/strategy.ts", "utf8");
  assert.ok(source.includes("CXSWITCH_VERSION = 29"));
  assert.ok(source.includes("V29 SIMPLE — COMPLETED DAILY EMA8/21 + CLOSED 4H STOCH RSI EXTREME + %K SLOPE + (DAILY PIVOT REJECTION OR MACD EXHAUSTION)"));
  assert.ok(source.includes("V29 SIMPLE — 2x ATR STOP / 5x ATR SINGLE TARGET (2.5R)"));
  assert.ok(source.includes("COMPLETED UTC DAILY EMA8/21"));
  assert.ok(strategy.includes("const TARGET_ATR_MULTIPLIER = 5;"));
  assert.match(strategy, /tp1:target,tp2:target,rr:2\.5/);
  assert.match(strategy, /signal\.tp1=target;signal\.tp2=target;signal\.rr=2\.5/);
  assert.doesNotMatch(source, /4x ATR|4× ATR|2\.0R/);
  assert.doesNotMatch(source, /SEPARATE FAST.*MACRO TRENDLINES|V31|7-STATE REGIME|4H STOCH RETEST/);
});
