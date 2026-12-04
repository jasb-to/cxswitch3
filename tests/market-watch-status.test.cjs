const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");

const jarvis = fs.readFileSync("lib/jarvis.ts", "utf8");
const page = fs.readFileSync("app/page.tsx", "utf8");

test("an idle pair is WATCH, not GOOD, when there is no active signal", () => {
  assert.match(jarvis, /verdict:"WATCH"/);
  assert.match(jarvis, /No active position/);
  assert.match(jarvis, /portfolioState:hasVeto\?"VETO":hasWarn\?"WARN":hasWatch\?"WATCH":"GOOD"/);
});

test("Jarvis derives the displayed direction from the completed daily EMA bias", () => {
  assert.match(jarvis, /directionFromDaily\(m\?\.dailyDirection\)/);
  assert.match(jarvis, /dailyDirection==="BEAR"\?"SHORT"/);
});

test("Jarvis gate diagnostics use the live Kraken price before the closed 4H close", () => {
  assert.match(jarvis, /Number\(m\?\.currentPrice\?\?m\?\.price\?\?0\)/);
});

test("dashboard falls back to the cron live price before the last closed 4H price", () => {
  assert.match(page, /price:number;currentPrice\?:number/);
  assert.match(page, /livePrice=prices\[pair\]\?\?m\?\.currentPrice\?\?m\?\.price/);
  assert.match(page, /p=prices\[pair\]\?\?m\?\.currentPrice\?\?m\?\.price/);
});

test("dashboard idle JARVIS badges do not default to green GOOD", () => {
  assert.match(page, /j\?\.verdict\|\|a\?\.jarvisVerdict\|\|"WATCH"/);
  assert.match(page, /j\?\.verdict\?\?a\?\.jarvisVerdict\?\?"WATCH"/);
});
