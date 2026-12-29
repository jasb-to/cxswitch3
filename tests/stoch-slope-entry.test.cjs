const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const ts = require("typescript");

require.extensions[".ts"] = (module, filename) => {
  const source = fs.readFileSync(filename, "utf8");
  const output = ts.transpileModule(source, {
    fileName: filename,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText;
  module._compile(output, filename);
};

const strategySource = fs.readFileSync("lib/strategy.ts", "utf8");
const { isStochSlopeAligned } = require("../lib/strategy.ts");

test("LONG ENTRY_1 requires closed 4H Stoch RSI %K to slope upward", () => {
  assert.equal(isStochSlopeAligned("LONG", 18, 17), true);
  assert.equal(isStochSlopeAligned("LONG", 17, 18), false);
  assert.equal(isStochSlopeAligned("LONG", 18, 18), false);
});

test("SHORT ENTRY_1 requires closed 4H Stoch RSI %K to slope downward", () => {
  assert.equal(isStochSlopeAligned("SHORT", 82, 83), true);
  assert.equal(isStochSlopeAligned("SHORT", 83, 82), false);
  assert.equal(isStochSlopeAligned("SHORT", 82, 82), false);
});

test("ENTRY_1 retains the existing directional extremes and adds slope confirmation", () => {
  const evaluate = strategySource.slice(
    strategySource.indexOf("export function evaluateGates"),
    strategySource.indexOf("export function generateSignal"),
  );
  const generate = strategySource.slice(
    strategySource.indexOf("export function generateSignal"),
    strategySource.indexOf("/** Reprice a candidate"),
  );
  assert.match(evaluate, /stochTurning=!!direction&&!!previousSt&&isStochSlopeAligned\(direction,st\.k,previousSt\.k\)/);
  assert.match(evaluate, /ready=!!direction&&extreme&&stochTurning&&structuralReady&&!active/);
  assert.match(generate, /!direction\|\|!extreme\|\|!stochTurning\|\|!structuralReady\|\|activePairPosition/);\n  assert.doesNotMatch(generate, /!nearTrendline/);
  assert.match(generate, /4H Stoch RSI %K has not turned in the trade direction/);
  assert.match(generate, /previousK=/);
  assert.match(generate, /structuralTrigger/);
});

test("market snapshot exposes the prior K and slope state for dashboard diagnostics", () => {
  const snapshot = strategySource.slice(strategySource.indexOf("export function getMarketSnapshot"));
  assert.match(snapshot, /stochK4hPrevious:previousSt\?\.k\?\?null/);
  assert.match(snapshot, /stochSlopeAligned:stochTurning/);
});
