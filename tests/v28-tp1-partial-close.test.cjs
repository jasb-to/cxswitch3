const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const read = (file) => fs.readFileSync(path.join(__dirname, "..", file), "utf8");
const strategy = read("lib/strategy.ts");
const cron = read("app/api/cron/route.ts");
const telegram = read("lib/telegram.ts");

test.skip("V28 TP1 is a 3% favourable underlying-price move for both directions (superseded by V29)", () => {
  assert.match(strategy, /const tp1=direction==="LONG"\?price\*1\.03:price\*0\.97;/);
  const expression = strategy.match(/const tp1=direction==="LONG"\?price\*1\.03:price\*0\.97;/)[0];
  const calculate = new Function("direction", "price", expression + " return tp1;");
  assert.equal(calculate("LONG", 100), 103);
  assert.equal(calculate("SHORT", 100), 97);
});

test.skip("V28 TP2 retains the existing ATR/swing target and remains the terminal target (superseded by V29)", () => {
  assert.match(strategy, /tp2:target/);
  assert.match(strategy, /const tp=signal\.tp2\?\?signal\.tp1;/);
  assert.match(strategy, /const target=direction==="LONG"\?price\+TP2_ATR_MULTIPLIER\*avalue:price-TP2_ATR_MULTIPLIER\*avalue/);
});

test.skip("TP1 sends one 50% partial-close instruction and keeps the remaining position active (superseded by V29)", () => {
  const reconcileStart = cron.indexOf("async function reconcileAlertOutcomes(");
  const reconcileEnd = cron.indexOf("\nexport async function GET", reconcileStart);
  const reconcile = cron.slice(reconcileStart, reconcileEnd);
  assert.match(reconcile, /tp1IsSeparate=/);
  assert.match(reconcile, /!alert\.tp1HitAt/);
  assert.match(reconcile, /closePct:50,remainingPct:50/);
  assert.match(reconcile, /alert\.tp1HitAt=Date\.now\(\)/);
  assert.match(reconcile, /management:\$\{alert\.id\}:tp1:partial_close/);
  assert.match(reconcile, /else if\(targetHit\)/);
  assert.match(reconcile, /else if\(tp1Hit\)/);
  assert.ok(reconcile.indexOf("else if(targetHit)") < reconcile.indexOf("else if(tp1Hit)"),
    "if one price jump crosses both targets, TP2 must close the full remaining position");
  assert.match(telegram, /CLOSE 50% OF THE POSITION NOW/);
  assert.match(telegram, /manual action — CX Switch does not execute exchange orders/);
});

test("legacy single-target signals are not treated as a partial TP1", () => {
  assert.match(cron, /Math\.abs\(tp1-tp2\)>Math\.max\(Math\.abs\(tp2\)\*1e-8,1e-10\)/);
});
