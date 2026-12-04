const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const ts = require("typescript");

const source = fs.readFileSync(path.join(__dirname, "../lib/reversal-watch.ts"), "utf8");
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
}).outputText;
const sandbox = { exports: {}, module: { exports: {} } };
sandbox.module.exports = sandbox.exports;
vm.runInNewContext(compiled, sandbox, { filename: "reversal-watch.js" });
const { evaluateV28ReversalWatch } = sandbox.module.exports;

function candles(count, close = 100) {
  return Array.from({ length: count }, (_, i) => ({
    timestamp: Date.UTC(2026, 0, 1) + i * 4 * 60 * 60 * 1000,
    open: close, high: close + 1, low: close - 1, close, volume: 1
  }));
}

test("V28 reversal observer ignores insufficient 4H history", () => {
  assert.equal(evaluateV28ReversalWatch("BTC", candles(59)), null);
});

test("V28 reversal observer requires 25 completed UTC daily candles", () => {
  // 60 candles span only ten UTC days, so daily macro must remain unavailable.
  assert.equal(evaluateV28ReversalWatch("BTC", candles(60)), null);
});

test("V28 reversal observer does not invent a trendline on a monotonic market", () => {
  const data = Array.from({ length: 6 * 35 }, (_, i) => {
    const close = 100 + i * 0.1;
    return {
      timestamp: Date.UTC(2026, 0, 1) + i * 4 * 60 * 60 * 1000,
      open: close, high: close + 0.01, low: close - 0.01, close, volume: 1
    };
  });
  assert.equal(evaluateV28ReversalWatch("BTC", data), null);
});

test("shadow observer is isolated from order, alert, and V29 state paths", () => {
  assert.doesNotMatch(source, /from ["']\.\/state["']/);
  assert.doesNotMatch(source, /from ["']\.\/telegram["']/);
  assert.match(source, /status=OBSERVE_ONLY/);
  const cron = fs.readFileSync(path.join(__dirname, "../app/api/cron/route.ts"), "utf8");
  assert.match(cron, /process\.env\.REVERSAL_WATCH_SHADOW==="true"/);
  assert.match(cron, /REVERSAL WATCH SHADOW/);
});
