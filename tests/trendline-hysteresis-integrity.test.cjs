const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const read = (file) => fs.readFileSync(path.join(__dirname, "..", file), "utf8");
const strategy = read("lib/strategy.ts");
const cron = read("app/api/cron/route.ts");

test("trendline cache uses an absolute timestamp anchor, not rolling array indices", () => {
  const match = strategy.match(/function getTrendline\([\s\S]*?\n\}/);
  assert.ok(match, "getTrendline must exist");
  const body = match[0];
  assert.match(body, /anchorTimestamp/);
  assert.match(body, /p\.timestamp - anchorTimestamp/);
  assert.match(body, /lastPivot\.timestamp - existing\.anchorTimestamp/);
  assert.match(body, /currentX = \(now - anchorTimestamp\)/);
  assert.doesNotMatch(body, /existing\.slope\s*\*\s*lastPivot\.index/);
  assert.doesNotMatch(body, /existing\.slope\s*\*\s*currentIndex/);
});

test("legacy index-based trendline cache is invalidated and real R-squared is retained", () => {
  assert.match(strategy, /Number\.isFinite\(existing\.anchorTimestamp\)/);
  assert.match(strategy, /r2: roundedR2/);
  assert.match(strategy, /r2: existing\.r2 \?\? 0/);
  assert.doesNotMatch(strategy, /r2: 0\.85/);
});

test("hysteresis is committed only after Telegram confirms alert delivery", () => {
  const commit = cron.indexOf("setHysteresis(signal.pair");
  const send = cron.indexOf("await sendAlert(");
  const accepted = cron.indexOf("status=sent reason=telegram_api_accepted");
  assert.ok(commit > send, "hysteresis commit must follow sendAlert");
  assert.ok(commit > accepted, "hysteresis commit must follow Telegram acceptance logging");
  assert.doesNotMatch(cron, /Commit hysteresis for generated entry signals before downstream dispatch checks/);
});
