const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");

test("active trade dashboard badge shows explicit stay or exit recommendation", () => {
  const source = fs.readFileSync(require.resolve("../app/page.tsx"), "utf8");
  assert.match(source, /label:"STAY IN TRADE"\|"EXIT TRADE"/);\n  assert.match(source, /managementAdvice\?\.recommendation\?\?a\.validity\?\.reason/);
  assert.doesNotMatch(source, /🟢 HOLD|🔴 EXIT["']/);
});
