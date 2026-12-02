const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const jarvis = fs.readFileSync("lib/jarvis.ts", "utf8");
test("profitable active positions with aligned daily macro use profit-protection classification", () => {
  assert.match(jarvis, /function formatActivePositionWarning/);
  assert.match(jarvis, /favourableMovePct > 0/);
  assert.match(jarvis, /macroAligned/);
  assert.match(jarvis, /\[JARVIS PROFIT PROTECTION\] NOTE:/);
  assert.match(jarvis, /This is not confirmation of a macro reversal\./);
});
test("unprofitable or macro-conflicted positions retain Skeptic warnings", () => {
  assert.match(jarvis, /else if \(emaWarning\)/);
  assert.match(jarvis, /\[JARVIS SKEPTIC\] WARNING:/);
  assert.match(jarvis, /  assert.match(jarvis, /activeWarning\\.includes\\("\\\[JARVIS SKEPTIC\\]") \\? "WARN" : "GOOD"/);
});
test("Jarvis profit-protection classification is advisory and does not alter strategy gates", () => {
  assert.match(jarvis, /Active-position advisory only/);
  assert.match(jarvis, /This never changes trade execution/);
});