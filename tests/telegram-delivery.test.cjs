const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const telegram = fs.readFileSync(path.join(root, "lib/telegram.ts"), "utf8");
const cron = fs.readFileSync(path.join(root, "app/api/cron/route.ts"), "utf8");

test("Telegram sender permits only trade-ready ENTRY_1 alerts", () => {
  assert.match(telegram, /type!=="ENTRY_1"/);
});

test("cron forwards the generated signal type without remapping it", () => {
  assert.match(cron, /signalType:signal\.type/);
});

test("sender requires Telegram API ok=true and a valid message_id", () => {
  assert.match(telegram, /payload\.ok!==true/);
  assert.match(telegram, /payload\.result\?\.message_id/);
  assert.match(telegram, /\[TELEGRAM\] accepted type=\$\{type\} message_id=\$\{messageId\}/);
});

test("a failed pre-send review releases the claimed lifecycle key", () => {
  assert.match(cron, /telegramClaimed&&!telegramSendStarted&&claimedTelegramKey/);
  assert.match(cron, /released lifecycle claim after pre-send failure/);
});

test("ambiguous Telegram outcomes retain the claim to avoid duplicate messages", () => {
  assert.match(cron, /status=ambiguous_delivery; retaining lifecycle claim/);
});

test("protected test endpoint can exercise each alert type without creating trades", () => {
  const endpoint = fs.readFileSync(path.join(root, "app/api/cron/test-telegram/route.ts"), "utf8");
  assert.match(endpoint, /requestedType === "all"/);
  assert.match(endpoint, /ALERT_TYPES = \["ENTRY_1"\]/);
  assert.doesNotMatch(endpoint, /ADD/);
  assert.match(endpoint, /sendAlert\(/);
  assert.match(endpoint, /testOnly: true/);
  assert.match(endpoint, /messageId: delivery\.messageId/);
});

test("ENTRY_2 has a separate confirmation-only Telegram sender", () => {
  assert.match(telegram, /sendEntry2ConfirmationAlert/);
  assert.match(telegram, /ENTRY_2 CONFIRMATION/);
  assert.match(telegram, /no new entry or position increase/i);
  assert.match(telegram, /Active Position status: STAY IN TRADE/);
  assert.match(telegram, /Only ENTRY_1 alerts are permitted/);
});

test("cron sends ENTRY_2 only for an existing same-direction active position and deduplicates by observation", () => {
  assert.equal(cron.includes('activityMatch[1]==="ENTRY_2"&&existing?.status==="ACTIVE"&&existing.direction===activityMatch[2]'), true);
  assert.match(cron, /entry2-confirmation:/);
  assert.match(cron, /sendEntry2ConfirmationAlert/);
  assert.match(cron, /ADD remains observation-only and unchanged/);
});
