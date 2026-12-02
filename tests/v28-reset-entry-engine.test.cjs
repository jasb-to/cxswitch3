const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");

const strategy = fs.readFileSync("lib/strategy.ts", "utf8");
const cron = fs.readFileSync("app/api/cron/route.ts", "utf8");

function section(source, start, end) {
  const a = source.indexOf(start);
  const b = end ? source.indexOf(end, a) : source.length;
  assert.notEqual(a, -1, "missing section start: " + start);
  assert.notEqual(b, -1, "missing section end: " + end);
  return source.slice(a, b);
}

test("reset entry engine uses daily EMA8/21 and only emits ENTRY_1", () => {
  const entry = section(strategy, "export function generateSignal(", "// --- MARKET SNAPSHOT ---");
  assert.match(entry, /trend1DMacro\(daily\)/);
  assert.match(entry, /type:"ENTRY_1"/);
  assert.doesNotMatch(entry, /type:"ENTRY_2"/);
  assert.doesNotMatch(entry, /trend1DFast\(daily\)/);
  assert.match(entry, /st\.k<20/);
  assert.match(entry, /st\.k>80/);
});

test.skip("4H EMA5/13 is trade management context, not an entry gate (superseded by V29)", () => {
  const entry = section(strategy, "export function generateSignal(", "// --- MARKET SNAPSHOT ---");
  assert.match(entry, /fourH5=ema\(closes,5\)/);
  assert.match(entry, /momentumAligned/);
  assert.doesNotMatch(entry, /fourHDirection===direction.*return/);
  const hold = section(strategy, "export function shouldHold(", "");
  assert.match(hold, /ageInHours<8/);
  assert.match(hold, /momentumAligned===false/);
});

test.skip("repeat-entry exhaustion lock remains until Stoch RSI leaves its directional extreme (superseded by V29)", () => {
  assert.match(strategy, /function isExhaustionBlocked/);
  assert.match(strategy, /setExhaustionLock/);
  assert.match(strategy, /stillExtreme=previous\.exhaustionDirection==="LONG"\?stochK<20:stochK>80/);
  const entry = section(strategy, "export function generateSignal(", "// --- MARKET SNAPSHOT ---");
  assert.match(entry, /isExhaustionBlocked\(pair,direction,st\.k\)/);
});

test.skip("hysteresis is price-banded for 24 hours and only committed after Telegram accepts delivery (superseded by V29)", () => {
  assert.match(strategy, /age>24\*60\*60\*1000/);
  assert.match(strategy, /HYSTERESIS_BAND = 0\.005/);
  const send = cron.indexOf("await sendAlert(");
  const commit = cron.indexOf("setHysteresis(signal.pair");
  assert.ok(send >= 0 && commit > send, "hysteresis must be committed after successful Telegram send");
  const beforeSend = cron.slice(0, send);
  assert.doesNotMatch(beforeSend, /setHysteresis\(signal\.pair/);
});

test("trendline is refit against current rolling-window pivots; stale cached R2 is not fabricated", () => {
  const trendline = section(strategy, "function getTrendline(", "// --- 1D TREND ---");
  assert.match(trendline, /const recentPivots = pivots\.slice\(-5\)/);
  assert.match(trendline, /const price = slope \* \(len - 1\) \+ intercept/);
  assert.doesNotMatch(trendline, /r2:\s*0\.85/);
  assert.doesNotMatch(trendline, /const existing = trendlineStore\.get/);
});
