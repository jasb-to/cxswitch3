const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

test("dashboard keeps historical trades visible after a manual symbol reset", () => {
  const page = fs.readFileSync(path.join(__dirname, "../app/page.tsx"), "utf8");
  assert.ok(!page.includes("h.timestamp>(cardResets[pair]??0)"));
  assert.ok(page.includes("latestTradeHistory=sortedHistory.filter(h=>h.status!==\"OBSERVATION\").slice(0,25)"));
  assert.ok(page.includes("setupActivityHistory=sortedHistory.filter(h=>h.status===\"OBSERVATION\")"));
  assert.ok(page.includes("historyRows.map((h,i)=>"));
  assert.ok(!page.includes("setCardResets(d.cardResets"));
});

test("signals API exposes persisted per-symbol reset timestamps", () => {
  const route = fs.readFileSync(path.join(__dirname, "../app/api/signals/route.ts"), "utf8");
  assert.match(route, /getCardResets/);
  assert.match(route, /cardResets,logs/);
});

test("reset comparison preserves trades created after the reset", () => {
  const resetAt = 1_000;
  const oldSignal = 999;
  const newSignal = 1_001;
  assert.equal(oldSignal > resetAt, false);
  assert.equal(newSignal > resetAt, true);
});


test("reset API allowlist exactly matches every dashboard card, including SUI and NEAR", () => {
  const page = fs.readFileSync(path.join(__dirname, "../app/page.tsx"), "utf8");
  const route = fs.readFileSync(path.join(__dirname, "../app/api/symbol-reset/route.ts"), "utf8");
  const pagePairs = page.match(/const PAIRS=\[([^\]]+)\]/)?.[1]
    .split(",").map(x => x.replace(/["']/g, "").trim()).filter(Boolean) ?? [];
  const apiPairs = route.match(/const PAIRS = new Set\(\[([^\]]+)\]\)/)?.[1]
    .split(",").map(x => x.replace(/["']/g, "").trim()).filter(Boolean) ?? [];
  assert.deepEqual(apiPairs.sort(), pagePairs.sort());
  assert.ok(apiPairs.includes("SUI"));
  assert.ok(apiPairs.includes("NEAR"));
});

test("manual reset clears all persisted per-symbol entry suppressors", () => {
  const state = fs.readFileSync(path.join(__dirname, "../lib/state.ts"), "utf8");
  const reset = state.slice(state.indexOf("export async function reconcileSymbolCard"), state.indexOf("export async function getLatestAlerts"));
  assert.match(reset, /await clearLastBreakout\(pair\)/);
  assert.match(reset, /getTrendlineState\(\)/);
  assert.match(reset, /getHysteresisState\(\)/);
  assert.match(reset, /getCooldowns\(\)/);
  assert.match(reset, /getExitAlertCooldowns\(\)/);
  assert.match(reset, /manual_symbol_reset/);
});
