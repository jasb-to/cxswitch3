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

test("ENTRY_1 uses fast-direction trendline; ENTRY_2 uses macro-direction trendline", () => {
  const evaluate = body("evaluateGates");
  const generate = body("generateSignal");
  assert.ok(evaluate.includes('getTrendline(pair,bars,fast.direction,"FAST")'));
  assert.ok(evaluate.includes('getTrendline(pair,bars,macro.direction,"MACRO")'));
  assert.ok(generate.includes('getTrendline(pair,bars,fast.direction,"FAST")'));
  assert.ok(generate.includes('getTrendline(pair,bars,macro.direction,"MACRO")'));
  assert.match(generate, /const signalTl=finalType==="ENTRY_1"\?trendlineFast:trendlineMacro/);
  assert.ok(strategySource.includes('const stateKey = `${pair}:${track}:${direction}`'));
});

test("ENTRY_1 uses fast daily EMA5/13, shared-line proximity and Stoch extreme", () => {
  const generate = body("generateSignal");
  assert.match(generate, /entry1Eligible=!!entry1TradeDirection&&nearFast&&stochExtremeFast&&!hardCap/);
  assert.match(generate, /rawType="ENTRY_1";rawDirection=entry1TradeDirection/);
});

test("ENTRY_2 uses macro EMA8/21, shared-line proximity and Stoch turn without requiring ENTRY_1", () => {
  const generate = body("generateSignal");
  assert.match(generate, /entry2Eligible=!!macro.direction&&nearMacro&&stochTurningMacro&&!stochExtremeMacro&&!hardCap/);
  assert.match(generate, /rawType="ENTRY_2";rawDirection=macro\.direction/);
  assert.match(generate, /const finalType=rawType/);
  assert.match(generate, /entry2Eligible=!!macro\.direction&&nearMacro&&stochTurningMacro/);
});

test("ADD is removed; active positions block additional ENTRY_1 and ENTRY_2 signals", () => {
  const evaluate = body("evaluateGates");
  const generate = body("generateSignal");
  assert.doesNotMatch(strategySource, /ADD/);
  assert.match(evaluate, /entry1Ready&&!activePairPosition/);
  assert.match(evaluate, /entry2Ready&&!activePairPosition/);
  assert.match(generate, /entry1Eligible&&!activePairPosition/);
  assert.match(generate, /entry2Eligible&&!activePairPosition/);
});

test("No global RSI or ADX exhaustion veto is applied to the entry stages", () => {
  assert.doesNotMatch(strategySource, /rsiExhausted|adxExhausted|RSI exhaustion|ADX >50/);
  assert.match(strategySource, /st\.k>95/);
  assert.match(strategySource, /st\.k<5/);
});

test("insufficient 4H history is reported clearly", () => {
  const result = generateSignal("TEST", [], [], []);
  assert.ok(result.debug.some(x => x.includes("Insufficient 4H candle data")));
});

test("insufficient Stoch history is reported as zero usable smoothed points", () => {
  assert.equal(getStochHistoryPointCount([]), 0);
  assert.equal(getStochHistoryPointCount(Array.from({ length: 30 }, (_, i) => 100 + i)), 0);
});
