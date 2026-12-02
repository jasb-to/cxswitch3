const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const ts = require("typescript");
require.extensions[".ts"] = (module, filename) => {
  const source = fs.readFileSync(filename, "utf8");
  const output = ts.transpileModule(source, { fileName: filename, compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText;
  module._compile(output, filename);
};
const strategySource = fs.readFileSync("lib/strategy.ts", "utf8");
const { getStochHistoryPointCount, generateSignal } = require("../lib/strategy.ts");
const body = (name) => {
  const start = strategySource.indexOf("export function " + name);
  const end = strategySource.indexOf("\nexport function ", start + 20);
  return strategySource.slice(start, end > 0 ? end : strategySource.length);
};

test.skip("ENTRY_1 uses daily EMA8/21, one macro trendline and directional 4H Stoch extreme (superseded by V29)", () => {
  const evaluate = body("evaluateGates");
  const generate = body("generateSignal");
  assert.match(evaluate, /trend1DMacro\(daily\)/);
  assert.match(generate, /trend1DMacro\(daily\)/);
  assert.match(generate, /getTrendline\(pair,bars,direction,"MACRO"\)/);
  assert.match(generate, /direction==="LONG"\?st\.k<20:direction==="SHORT"\?st\.k>80/);
  assert.match(generate, /type:"ENTRY_1"/);
  assert.doesNotMatch(generate, /type:"ENTRY_2"/);
});

test.skip("active positions, directional portfolio cap, exhaustion and hysteresis suppress repeat ENTRY_1 (superseded by V29)", () => {
  const generate = body("generateSignal");
  assert.match(generate, /activePairPosition/);
  assert.match(generate, /correlationCapBlocked/);
  assert.match(generate, /isExhaustionBlocked\(pair,direction,st\.k\)/);
  assert.match(generate, /isHysteresisBlocked\(pair,"ENTRY_1",price,candleTimestamp\)/);
  assert.doesNotMatch(generate, /type:"ADD"/);
});

test.skip("4H EMA5/13 is only management context, not an entry veto (superseded by V29)", () => {
  const generate = body("generateSignal");
  assert.match(generate, /fourH5=ema\(closes,5\)/);
  assert.match(generate, /momentumAligned/);
  assert.doesNotMatch(generate, /if\(momentumAligned/);
});

test("insufficient 4H history is reported clearly", () => {
  const result = generateSignal("TEST", [], [], []);
  assert.ok(result.debug.some(x => x.includes("Insufficient 4H candle data")));
});

test("insufficient Stoch history is reported as zero usable smoothed points", () => {
  assert.equal(getStochHistoryPointCount([]), 0);
  assert.equal(getStochHistoryPointCount(Array.from({ length: 30 }, (_, i) => 100 + i)), 0);
});
