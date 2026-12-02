const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const strategy = fs.readFileSync("lib/strategy.ts", "utf8");
const cron = fs.readFileSync("app/api/cron/route.ts", "utf8");
const dashboard = fs.readFileSync("app/page.tsx", "utf8");
const jarvis = fs.readFileSync("lib/jarvis.ts", "utf8");
const telegram = fs.readFileSync("lib/telegram.ts", "utf8");

function section(source, start, end) {
  const a = source.indexOf(start);
  const b = end ? source.indexOf(end, a) : source.length;
  assert.notEqual(a, -1);
  assert.notEqual(b, -1);
  return source.slice(a, b);
}
const entry = section(strategy, "export function generateSignal(", "// --- MARKET SNAPSHOT ---");
const hold = section(strategy, "export function shouldHold(", "");

test("Daily macro direction is EMA8/21 and is the only ENTRY_1 direction", () => {
  assert.match(entry, /trend1DMacro\(daily\)/);
  assert.match(entry, /type:"ENTRY_1"/);
  assert.doesNotMatch(entry, /type:"ENTRY_2"/);
  assert.doesNotMatch(entry, /trend1DFast\(daily\)/);
});

test("ENTRY_1 requires the directional Stoch extreme and macro trendline proximity", () => {
  assert.match(entry, /getTrendline\(pair,bars,direction,"MACRO"\)/);
  assert.match(entry, /direction==="LONG"\?st\.k<20:direction==="SHORT"\?st\.k>80/);
  assert.match(entry, /Math\.abs\(distance\)<1\.2/);
  assert.match(entry, /hardCap/);
});

test("4H EMA5/13 is management context only, not an entry veto", () => {
  assert.match(entry, /fourH5=ema\(closes,5\)/);
  assert.match(entry, /fourH13=ema\(closes,13\)/);
  assert.match(entry, /momentumAligned/);
  assert.doesNotMatch(entry, /if\(momentumAligned/);
  assert.match(hold, /ageInHours<8/);
  assert.match(hold, /momentumAligned===false&&!profitable/);
  assert.match(hold, /4h_ema5_13_misaligned_profitable_hold/);
});

test("repeat-entry exhaustion lock clears only after Stoch exits its directional extreme", () => {
  assert.match(strategy, /function isExhaustionBlocked/);
  assert.match(strategy, /setExhaustionLock/);
  assert.match(strategy, /stillExtreme=previous\.exhaustionDirection==="LONG"\?stochK<20:stochK>80/);
  assert.match(entry, /isExhaustionBlocked\(pair,direction,st\.k\)/);
  assert.match(cron, /setExhaustionLock\(signal\.pair,signal\.direction/);
});

test("hysteresis is 24-hour and 0.5% price-banded, committed after successful Telegram delivery", () => {
  assert.match(strategy, /const HYSTERESIS_BAND = 0\.005/);
  assert.match(strategy, /age>24\*60\*60\*1000/);
  const send = cron.indexOf("await sendAlert(");
  const commit = cron.indexOf("setHysteresis(signal.pair");
  assert.ok(send >= 0 && commit > send);
  assert.doesNotMatch(cron.slice(0, send), /setHysteresis\(signal\.pair/);
});

test("active pair and two-position directional cap remain enforced", () => {
  assert.match(entry, /activePairPosition/);
  assert.match(entry, /correlationCapBlocked/);
  assert.match(entry, /Correlation cap reached: already 2 active/);
});

test("trendline cache is refit on the current rolling window without fabricated R2", () => {
  const line = section(strategy, "function getTrendline(", "// --- 1D TREND ---");
  assert.match(line, /const recentPivots = pivots\.slice\(-5\)/);
  assert.match(line, /const price = slope \* \(len - 1\) \+ intercept/);
  assert.doesNotMatch(line, /r2:\s*0\.85/);
  assert.doesNotMatch(line, /const existing = trendlineStore\.get/);
});

test("cron publishes one live-price trendline distance for the dashboard and Jarvis", () => {
  assert.match(cron, /snapshot\.currentPrice=price;const trendlinePrice=Number\(snapshot\.trendlinePrice\);const liveTrendlineDistancePct=.*Math\.abs\(price-trendlinePrice\)\/trendlinePrice\*100/);
  assert.match(cron, /snapshot\.trendlineDistancePct=liveTrendlineDistancePct;snapshot\.distToTrendline=liveTrendlineDistancePct/);
});

test("dashboard status suffix uses the same live distance as the detail row", () => {
  assert.match(dashboard, /const trendlineNote=typeof trendlineDistancePct==="number"/);
});

test("Jarvis recomputes proximity from the same live price and trendline as ENTRY_1", () => {\n  assert.match(jarvis, /function liveTrendlineDistancePct\\(m:any\\)/);\n  assert.match(jarvis, /Math\\.abs\\(price-line\\)\\/line\\*100/);\n  assert.match(jarvis, /const distance=liveTrendlineDistancePct\\(m\\)/);\n  assert.match(jarvis, /distance!==null&&distance<1\\.2/);\n  assert.match(jarvis, /const tlDistance=liveTrendlineDistancePct\\(market\\)/);\n});\n\ntest("dashboard keeps the daily macro while omitting redundant fast-momentum panels", () => {
  assert.match(dashboard, /DAILY MACRO \(8\/21\)/);
  assert.doesNotMatch(dashboard, /FAST BIAS \(5\/13\)/);
  assert.doesNotMatch(dashboard, /4H EMA5\/13 MOMENTUM/);
});

test("Telegram entry alerts show TP1 and TP2 without RR calculations", () => {
  assert.match(telegram, /TP1: \$\{formatPrice\(tp1\)\}/);
  assert.match(telegram, /TP2: \$\{formatPrice\(tp2\)\}/);
  assert.doesNotMatch(telegram, /RR \(TP1\)|RR \(TP2\)|rrTp1|rrTp2/);
});

test("Telegram legacy sender accepts ENTRY_1/ENTRY_2 while this strategy generates ENTRY_1 only", () => {
  assert.match(telegram, /type!=="ENTRY_1"&&type!=="ENTRY_2"/);
  assert.doesNotMatch(entry, /type:"ENTRY_2"/);
});
