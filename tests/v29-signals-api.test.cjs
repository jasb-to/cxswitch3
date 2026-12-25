const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");

const api = fs.readFileSync("app/api/signals/route.ts", "utf8");
function section(start, end) {
  const a = api.indexOf(start);
  const b = end ? api.indexOf(end, a) : api.length;
  assert.notEqual(a, -1);
  assert.notEqual(b, -1);
  return api.slice(a, b);
}

const validity = section("function alertValidity(", "function momentumState(");
const management = section("function managementAdvice(", "function latestAlertMomentum(");
const momentum = section("function latestAlertMomentum(", "export async function GET()");

test("V29 alerts have no 24-hour TTL or 6% drift expiry; legacy V28 alerts are stale", () => {
  assert.match(validity, /Number\(h\.version\?\?0\)<29/);
  assert.match(validity, /Legacy V28 alert superseded by V29/);
  assert.doesNotMatch(validity, /24\*60\*60|drift|limit=0\.06/);
  assert.match(validity, /V29 SIMPLE alert remains active until fixed stop or target/);
});

test("V29 management advice uses only fixed stop and single full target", () => {
  assert.match(management, /hold\.reason==="sl_hit"/);
  assert.match(management, /hold\.reason==="tp_hit"/);
  assert.match(management, /CLOSE FULL POSITION/);
  assert.doesNotMatch(management, /TP1|50%|trailing|ema_reversal|chandelier/);
});

test("V29 latest alert momentum has no legacy TTL and uses live current price", () => {
  assert.match(momentum, /Number\(h\.version\?\?0\)<29/);
  assert.doesNotMatch(momentum, /24\*60\*60/);
  assert.match(momentum, /market\?\.currentPrice\?\?market\?\.price/);
});

test("dashboard API output uses one target and daily EMA/Stoch diagnostics", () => {
  assert.match(api, /TARGET \$\{h\.tp2\?\?h\.target/);
  assert.match(api, /4H Stoch K=/);
  assert.doesNotMatch(api, /TP1=\$\{active\.tp1|TP1 \$\{h\.tp1/);
});
