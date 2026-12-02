const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const source = fs.readFileSync("lib/strategy.ts", "utf8");
const entry = source.slice(source.indexOf("export function generateSignal("), source.indexOf("// --- MARKET SNAPSHOT ---"));

test("ENTRY_1 uses the 4 ATR target and 1.5 minimum R:R gate", () => {
  assert.match(entry, /const target=direction==="LONG"\?price\+TP2_ATR_MULTIPLIER\*avalue:price-TP2_ATR_MULTIPLIER\*avalue/);
  assert.match(source, /const MIN_RR = 1.5/);
  assert.match(entry, /originalRr<MIN_RR/);
  assert.doesNotMatch(entry, /price\+15\*avalue|price-15\*avalue/);
});

test("ENTRY_1 retains the 15x liquidation-buffer stop clamp", () => {
  assert.match(source, /const MAX_LEVERAGE = 15/);
  assert.match(source, /MAINTENANCE_MARGIN_RATE = 0\.01/);
  assert.match(entry, /liquidationPrice/);
  assert.match(entry, /stop=liquidationPrice/);
  assert.match(entry, /actualRr=actualRisk>0\?actualReward\/actualRisk:NaN/);
});
