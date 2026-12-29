const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");

const strategy = fs.readFileSync("lib/strategy.ts", "utf8");
const cron = fs.readFileSync("app/api/cron/route.ts", "utf8");
const state = fs.readFileSync("lib/state.ts", "utf8");
const page = fs.readFileSync("app/page.tsx", "utf8");
const telegram = fs.readFileSync("lib/telegram.ts", "utf8");

function shouldHoldSource() {
  const start = strategy.indexOf("export function shouldHold(");
  assert.notEqual(start, -1, "V29 shouldHold implementation must exist");
  const end = strategy.indexOf("\n}", start);
  assert.notEqual(end, -1, "V29 shouldHold implementation must be closed");
  return strategy.slice(start, end + 2);
}

test("V29 position management remains fixed 2x ATR stop / 5x ATR target only", () => {
  const source = shouldHoldSource();
  assert.ok(source.includes('"sl_hit"'));
  assert.ok(source.includes('"tp_hit"'));
  assert.ok(source.includes("fixed_2x_atr_stop_5x_atr_target_only"));
  assert.ok(source.includes("stopTouchedByPrice"));
  assert.ok(source.includes("targetTouchedByPrice"));
  assert.doesNotMatch(source, /stoch_extreme_opposite_exit|daily_ema8_21_reversed|4h_ema5_13_misaligned/);
});

test("cron commits stop/target exits before attempting management Telegram delivery", () => {
  const start = cron.indexOf("async function observeAlertManagement");
  const end = cron.indexOf("async function reconcileAlertOutcomes", start);
  const source = cron.slice(start, end);
  assert.ok(source.includes("shouldHold(toSignalLike(alert)"));
  assert.ok(source.includes("archiveClosedSignalHistory(alert.id,exitStatus,hold.reason,exitPrice)"));
  assert.ok(source.indexOf("archiveClosedSignalHistory") < source.indexOf("sendManagementAlert"));
});

test("ENTRY_2 and ADD are recorded as observations, never active trades or latest alerts", () => {
  assert.ok(cron.includes("appendStrategyActivityHistory"));
  assert.ok(cron.includes("activityBarTimestamp"));
  assert.ok(state.includes('status:"OBSERVATION"'));
  assert.ok(state.includes('h.status!=="OBSERVATION"'));
});

test("Telegram sends only trade-ready ENTRY_1 alerts", () => {
  assert.ok(telegram.includes('type!=="ENTRY_1"'));
  assert.doesNotMatch(telegram,/type==="ENTRY_2"|type==="ADD"/);
});

test("trade history shows the latest 25 records without hiding manual-reset history", () => {
  assert.ok(page.includes("latestTradeHistory=sortedHistory.filter(h=>h.status!==\"OBSERVATION\").slice(0,25)"));
  assert.ok(page.includes("setupActivityHistory=sortedHistory.filter(h=>h.status===\"OBSERVATION\")"));
  assert.ok(page.includes("historyRows.map((h,i)=>"));
  assert.ok(!page.includes("history.filter(h=>{const pair=h.pair;return h.timestamp>(cardResets[pair]??0)}"));
  assert.ok(page.includes('h.status==="OBSERVATION"?"OBSERVATION · NO TRADE"'));
});
