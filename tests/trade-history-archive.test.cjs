const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");

const state = fs.readFileSync("lib/state.ts", "utf8");
const cron = fs.readFileSync("app/api/cron/route.ts", "utf8");
const audit = fs.readFileSync("supabase/queries/trade_history_expectancy.sql", "utf8");

test("hot KV history is capped at 100 while retaining active signals first", () => {
  assert.match(state, /const SIGNAL_HISTORY_MAX = 100/);
  assert.match(state, /history\.filter\(entry=>entry\.status==="ACTIVE"\)/);
  assert.match(state, /const bounded=\[\.\.\.active\.slice\(0,SIGNAL_HISTORY_MAX\),\.\.\.closed\.slice/);
  assert.match(state, /redis\.set\(SIGNAL_HISTORY_KEY,bounded\)/);
  assert.match(state, /return recent\.slice\(-SIGNAL_HISTORY_MAX\)/);
});

test("dashboard history merges archived trades with recent KV observations without mutating the archive", () => {
  assert.ok(state.includes("export async function getDashboardSignalHistory(recentOverride?:SignalHistoryEntry[])"));
  assert.ok(state.includes('from("trade_history")'));
  assert.ok(state.includes("DASHBOARD_HISTORY_MAX = 150"));
  assert.ok(state.includes("merged.set(entry.id,entry)"));
  assert.ok(state.includes("merged.set(archived.id,archived)"));
  assert.ok(state.includes('status:"OBSERVATION"'));
  const route = fs.readFileSync("app/api/signals/route.ts", "utf8");
  assert.ok(route.includes("getDashboardSignalHistory"));
  assert.ok(route.includes("recentSignalHistory"));
});

test("closed trades are durably upserted before removal from KV and retries are idempotent", () => {
  const archiveStart = state.indexOf("export async function archiveClosedSignalHistory");
  const archiveEnd = state.indexOf("export async function updateSignalHistoryStatus", archiveStart);
  const archive = state.slice(archiveStart, archiveEnd);
  const upsert = archive.indexOf('.from("trade_history").upsert');
  const evict = archive.indexOf("await setSignalHistory(history.filter");
  assert.ok(upsert >= 0 && evict > upsert, "archive SQL must confirm before hot-cache eviction");
  assert.ok(archive.includes("already archived; treating retry as successful"));
  assert.ok(state.includes('new Set<HistoryStatus>(["TP_HIT","SL_HIT","EXPIRED","FAILED"])'));
  assert.ok(archive.includes("pnl:tradePnlPct(entry)"));
  assert.ok(archive.includes("regime:entry.regime"));
});

test("cron routes all terminal trade outcomes through the SQL archive", () => {
  assert.ok(cron.includes('archiveClosedSignalHistory(alert.id,exitStatus,hold.reason,exitPrice)'));
  assert.ok(cron.includes('archiveClosedSignalHistory(alert.id,"SL_HIT","sl_hit",exitPrice)'));
  assert.ok(cron.includes('archiveClosedSignalHistory(alert.id,"TP_HIT","tp_hit",exitPrice)'));
  assert.ok(cron.includes('archiveClosedSignalHistory(trade.id,"EXPIRED","manual_symbol_reset",undefined)'));
});

test("expectancy audit reads the SQL archive and derives R without reading KV", () => {
  assert.match(audit, /from public\.trade_history/);
  assert.match(audit, /expectancy_r/);
  assert.doesNotMatch(audit, /cxswitch_kv|signal_history/);
});
