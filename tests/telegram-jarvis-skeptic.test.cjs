const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");

const telegram = fs.readFileSync("lib/telegram.ts", "utf8");
const cron = fs.readFileSync("app/api/cron/route.ts", "utf8");
const sender = telegram.slice(telegram.indexOf("export async function sendAlert"), telegram.indexOf("export async function sendJarvisUpdate"));

test("trade-ready Telegram alerts do not include progressive Jarvis skeptic commentary", () => {
  assert.doesNotMatch(sender, /skepticWarning|JARVIS SKEPTIC/);
});

test("progressive market intelligence does not create Telegram notifications", () => {
  assert.match(cron, /if\(signal\.type!==\"ENTRY_1\"\)/);
  assert.match(cron, /internal setup only; no Telegram or trade alert/);
  assert.doesNotMatch(cron, /sendJarvisOpportunity|sendJarvisUpdate/);
});
