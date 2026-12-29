const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const read = (file) => fs.readFileSync(path.join(__dirname, "..", file), "utf8");
const state = read("lib/state.ts");
const strategy = read("lib/strategy.ts");
const cron = read("app/api/cron/route.ts");
const telegram = read("lib/telegram.ts");
const migration = read("supabase/migrations/20261130235000_create_trade_history_archive.sql");

test("priceRound uses the requested price-aware precision boundaries", () => {
  const match = strategy.match(/export function priceRound\(price:number\):number \{([\s\S]*?)\n\}/);
  assert.ok(match, "priceRound must be exported");
  const priceRound = new Function("price", match[1]);
  assert.equal(priceRound(1000.129), 1000.13, ">1000 uses 2 decimals");
  assert.equal(priceRound(100.12345), 100.123, ">1 uses 3 decimals");
  assert.equal(priceRound(0.123456), 0.1235, ">0.1 uses 4 decimals");
  assert.equal(priceRound(0.01234567), 0.012346, "<=0.1 uses 6 decimals");
});

test.skip("Signal keeps raw entry, stop and targets; Telegram formats display prices (superseded by V29)", () => {
  assert.match(strategy, /entry:price,stop,tp1,tp2:target/);
  assert.match(telegram, /if\(n>1000\)return n\.toFixed\(2\)/);
  assert.match(telegram, /if\(n>1\)return n\.toFixed\(3\)/);
  assert.match(telegram, /if\(n>0\.1\)return n\.toFixed\(4\)/);
  assert.match(telegram, /return n\.toFixed\(6\)/);
});

test("recent signal history stays capped in KV while terminal trades are archived in SQL", () => {
  assert.match(state, /const SIGNAL_HISTORY_MAX = 100/);
  assert.match(state, /const bounded=\[\.\.\.active\.slice\(0,SIGNAL_HISTORY_MAX\),\.\.\.closed\.slice/);
  assert.match(state, /redis\.set\(SIGNAL_HISTORY_KEY,bounded\)/);
  assert.match(state, /from\("trade_history"\)\.upsert\(row,\{onConflict:"id"\}\)/);
  assert.match(state, /Only evict from the hot KV cache after the idempotent SQL upsert confirms/);
  assert.match(state, /already archived; treating retry as successful/);
  assert.match(state, /tradePnlPct/);
  assert.match(state, /regime:entry\.regime\?\?entry\.context\?\.regime/);
  assert.match(migration, /create table if not exists public\.trade_history/);
  assert.match(migration, /signal_timestamp bigint not null/);
  assert.match(migration, /exit_price numeric/);
  assert.match(migration, /pnl numeric/);
  assert.match(migration, /regime text/);
  assert.match(migration, /enable row level security/);
  assert.match(migration, /on conflict \(id\) do nothing/);
});

test.skip("shouldHold returns the exact input price on an exit and cron persists that same Kraken price and reason (superseded by V29)", () => {
  assert.match(strategy, /export interface HoldResult[\s\S]*?exitPrice\?:number/);
  assert.equal((strategy.slice(strategy.indexOf("export function shouldHold(")).match(/shouldHold:false/g) || []).length, 4, "all four existing exit branches remain represented");
  assert.equal((strategy.slice(strategy.indexOf("export function shouldHold(")).match(/exitPrice:p/g) || []).length, 4, "every shouldHold exit carries the exact input price");
  assert.match(cron, /const price=Number\(market\?\.currentPrice\)/);
  assert.match(cron, /const exitPrice=Number\(hold\.exitPrice\?\?price\)/);
  assert.match(cron, /if\(exitPrice!==price\)throw new Error/);
  assert.ok(cron.includes("archiveClosedSignalHistory(alert.id,exitStatus,hold.reason,exitPrice)"));
  assert.match(cron, /reason=\$\{hold\.reason\} shouldHoldPrice=\$\{exitPrice\} historyExitPrice=\$\{exitPrice\} source=KrakenTicker/);
});
