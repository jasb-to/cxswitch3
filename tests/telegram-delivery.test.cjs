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
test("ENTRY_1 Telegram message contains trade essentials but omits verbose market commentary", () => {
  assert.match(telegram, /\`Entry: \$\{formatPrice\(entry\)\} · MARKET\`/);
  assert.match(telegram, /\`SL: \$\{formatPrice\(stop\)\}\`/);
  assert.match(telegram, /\`Size: \$\{sizeText\}\`/);
  assert.match(telegram, /JARVIS: \$\{jarvis\.verdict\}/);
  assert.match(telegram, /reasonText/);
  assert.doesNotMatch(telegram, /MARKET CONTEXT · ADVISORY ONLY/);
  assert.doesNotMatch(telegram, /PRICE ACTION · BTC 4H/);
});
