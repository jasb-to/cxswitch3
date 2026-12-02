const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const read = (file) => fs.readFileSync(path.join(__dirname, "..", file), "utf8");
const strategy = read("lib/strategy.ts");
const route = read("app/api/cron/route.ts");
const state = read("lib/state.ts");
const telegram = read("lib/telegram.ts");

test.skip("V28 duplicate suppression is 24-hour and price-banded, with KV persistence (superseded by V29)", () => {
  assert.match(strategy, /const HYSTERESIS_BAND = 0\.005/);
  assert.match(strategy, /lastSignalCandleTimestamp/);
  assert.match(strategy, /isHysteresisBlocked\(/);
  assert.match(strategy, /age>24\*60\*60\*1000/);
  assert.match(strategy, /getHysteresisState/);
  assert.match(strategy, /setHysteresisState/);
  assert.match(route, /loadTrendlinesFromKV\(\)/);
  assert.match(route, /saveTrendlinesToKV\(\)/);
  assert.match(state, /v28_hysteresis_state/);
});

test.skip("ENTRY_1 is the only generated signal and active pairs are suppressed (superseded by V29)", () => {
  const entry = strategy.slice(strategy.indexOf("export function generateSignal("), strategy.indexOf("// --- MARKET SNAPSHOT ---"));
  assert.match(entry, /type:"ENTRY_1"/);
  assert.doesNotMatch(entry, /type:"ENTRY_2"/);
  assert.match(entry, /activePairPosition/);
  assert.match(entry, /correlationCapBlocked/);
});

test.skip("4H EMA5/13 misalignment exits losing trades but never tightens profitable stops (superseded by V29)", () => {
  const start = strategy.indexOf("export function shouldHold(");
  assert.notEqual(start, -1);
  const hold = strategy.slice(start);
  assert.match(hold, /4h_ema5_13_misaligned_unprofitable_exit/);
  assert.match(hold, /momentumAligned===false&&!profitable/);
  assert.match(hold, /4h_ema5_13_misaligned_profitable_hold/);
  assert.doesNotMatch(hold, /newStop:s\.entry/);
  assert.doesNotMatch(hold, /tighten_stop_to_entry/);
});

test("cron management uses a live Kraken ticker and history mutations are serialized", () => {
  assert.match(route, /getCurrentPrice/);
  assert.ok(route.includes("currentPrice:Number(candles.livePrice)"));
  assert.match(state, /createSerialQueue/);
  assert.match(state, /runSignalHistoryMutation/);
});

test("stop-hit Telegram alerts require the original stop threshold to be reached", () => {
  assert.match(telegram, /actualStopReached/);
  assert.match(telegram, /hit stop at/);
  assert.match(route, /kind:"STOP_HIT",price:exitPrice,stop,reason:"sl_hit"/);
});

test("Telegram entry sender permits only ENTRY_1 and ENTRY_2", () => {
  assert.match(telegram, /type!=="ENTRY_1"&&type!=="ENTRY_2"/);
  assert.match(route, /signalType:signal\.type/);
});

test.skip("no-signal diagnostics report hysteresis rather than a generic missing Signal object (superseded by V29)", () => {
  assert.match(route, /startsWith\("\[HYSTERESIS\]"\)/);
  assert.match(route, /detail=\$\{snapshot\.strategyStatus\}/);
});
