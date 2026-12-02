const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const strategy = fs.readFileSync("lib/strategy.ts", "utf8");
const cron = fs.readFileSync("app/api/cron/route.ts", "utf8");
const telegram = fs.readFileSync("lib/telegram.ts", "utf8");

test.skip("V28 active trade exit checks include hard stop, one target, daily reversal and opposite Stoch extreme (superseded by V29)", () => {
  assert.ok(strategy.includes('reason:"sl_hit"'));
  assert.ok(strategy.includes('reason:"tp_hit"'));
  assert.ok(strategy.includes('reason:"daily_ema8_21_reversed_unprofitable"'));
  assert.ok(strategy.includes('reason:"stoch_extreme_opposite_exit"'));
  assert.ok(strategy.includes('const ttl=24*60*60*1000;'));
});

test.skip("target is one 4 ATR objective; TP2 is compatibility mirror only (superseded by V29)", () => {
  assert.match(strategy, /const target=direction==="LONG"\?price\+TP2_ATR_MULTIPLIER\*avalue:price-TP2_ATR_MULTIPLIER\*avalue/);
  assert.ok(strategy.includes("tp2:target"));
  assert.doesNotMatch(strategy, /entry\+15\*a|entry-15\*a/);
});

test("active management calls V28 shouldHold with live price and persists exits", () => {
  assert.ok(cron.includes("shouldHold(toSignalLike(alert)"));
  assert.ok(cron.includes("currentPrice:Number(candles.livePrice)"));
  assert.ok(cron.includes('"stoch_extreme_opposite_exit"'));
  assert.ok(cron.includes('"daily_ema8_21_reversed_unprofitable"'));
  assert.ok(!cron.includes("hold.newStop"));
});

test("alert matrix permits only ENTRY_1 and ENTRY_2", () => {
  assert.ok(telegram.includes('type!=="ENTRY_1"&&type!=="ENTRY_2'));
  assert.doesNotMatch(telegram,/ADD/);
  assert.ok(cron.includes("ENTRY_2"));
});
