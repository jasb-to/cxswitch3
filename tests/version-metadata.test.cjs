const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");

test("system metadata identifies V29 completed daily EMA8/21 and closed 4H Stoch strategy", () => {
  const source = fs.readFileSync("lib/version.ts", "utf8");
  assert.ok(source.includes("CXSWITCH_VERSION = 29"));
  assert.ok(source.includes("V29 COMPLETED DAILY EMA5/13 ENTRY_1 + EMA8/21 MACRO + SHARED 4H TRENDLINE"));
  assert.ok(source.includes("COMPLETED UTC DAILY EMA8/21"));
  assert.doesNotMatch(source, /SEPARATE FAST.*MACRO TRENDLINES|V31|7-STATE REGIME|4H STOCH RETEST/);
});
