const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const strategy = fs.readFileSync("lib/strategy.ts", "utf8");
const entry = strategy.slice(strategy.indexOf("export function generateSignal("), strategy.indexOf("// --- MARKET SNAPSHOT ---"));

test.skip("ENTRY_1 stop uses the last 20 4H candles or 2 ATR, whichever is wider (superseded by V29)", () => {
  assert.ok(entry.includes("recent=bars.slice(-20)"));
  assert.ok(entry.includes("Math.min(low,price-2*avalue)"));
  assert.ok(entry.includes("Math.max(high,price+2*avalue)"));
});

test.skip("ENTRY_1 retains the 15x liquidation-buffer stop clamp and recalculates protected R:R (superseded by V29)", () => {
  assert.match(strategy, /const MAX_LEVERAGE = 15/);
  assert.match(strategy, /MAINTENANCE_MARGIN_RATE = 0\.01/);
  assert.match(entry, /liquidationPrice/);
  assert.match(entry, /stop=liquidationPrice/);
  assert.match(entry, /actualRr=actualRisk>0\?actualReward\/actualRisk:NaN/);
});

test.skip("ENTRY_1 uses one macro-direction trendline refit from the current rolling window (superseded by V29)", () => {
  assert.match(entry, /getTrendline\(pair,bars,direction,"MACRO"\)/);
  const trendlineStart = strategy.indexOf("function getTrendline(");
  const trendlineEnd = strategy.indexOf("// --- 1D TREND ---", trendlineStart);
  const trendline = strategy.slice(trendlineStart, trendlineEnd);
  assert.match(trendline, /const recentPivots = pivots\.slice\(-5\)/);
  assert.match(trendline, /const price = slope \* \(len - 1\) \+ intercept/);
  assert.doesNotMatch(trendline, /r2:\s*0\.85/);
  assert.doesNotMatch(trendline, /const existing = trendlineStore\.get/);
});

test("Track-scoped trendline KV migration preserves scoped keys and duplicates legacy pair:direction keys", () => {
  assert.ok(strategy.includes('const trackSpecific = key.match(/^(.*):(FAST|MACRO):(LONG|SHORT)$/)'));
  assert.ok(strategy.includes('const legacyDirection = key.match(/^(.*):(LONG|SHORT)$/)'));
  assert.match(strategy, /for \(const track of \["FAST", "MACRO"\] as const\)/);
  assert.ok(strategy.includes('const migratedKey = `${legacyDirection[1]}:${track}:${legacyDirection[2]}`'));
  assert.ok(strategy.includes('for (const track of ["FAST", "MACRO"] as const)'));
  assert.ok(strategy.includes('for (const [key, value] of selected) trendlineStore.set(key, value.data as TrendlineState)'));
  assert.ok(strategy.includes('for (const [key, data] of trendlineStore.entries())'));
  assert.ok(strategy.includes('state[key] = data;'));
  assert.match(strategy, /for \(const \[key, value\] of selected\) trendlineStore\.set\(key,/);
  assert.match(strategy, /for \(const \[key, data\] of trendlineStore\.entries\(\)\)\s*\{\s*state\[key\] = data;/);
});
