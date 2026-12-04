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
  assert.match(source, /rewardRisk:0\.75/);
  const cron = fs.readFileSync(path.join(__dirname, "../app/api/cron/route.ts"), "utf8");
  assert.match(cron, /process\.env\.REVERSAL_WATCH_SHADOW==="true"/);
  assert.match(cron, /REVERSAL WATCH SHADOW/);
  const signalDecision = cron.indexOf("let signal=result.signal;");
  const shadowObserver = cron.indexOf("// Independent V28-era paper observer.");
  const v29FillCheck = cron.indexOf("const nextCandle=await getLive4HCandle(pair);", signalDecision);
  assert.ok(signalDecision >= 0 && v29FillCheck > signalDecision && shadowObserver > v29FillCheck,
    "V29 next-open fill decision must run before shadow observer");
});

test("shadow paper trade enters at next 4H open with 2ATR stop and 1.5ATR target", () => {
  const candidate = {
    pair: "BTC", direction: "LONG", dailyDirection: "SHORT",
    closed4hTimestamp: 1000, atr14: 10, referencePrice: 100,
    trendlinePrice: 100, trendlineDistancePct: 0.5, stochK: 12, stochD: 10
  };
  const { emptyV28ReversalShadowState, advanceV28ReversalShadow } = sandbox.module.exports;
  const result = advanceV28ReversalShadow(
    emptyV28ReversalShadowState(), [], candidate,
    { timestamp: 2000, open: 101, high: 102, low: 100 }
  );
  assert.equal(result.state.active.entry, 101);
  assert.equal(result.state.active.stop, 81);
  assert.equal(result.state.active.target, 116);
  assert.equal(result.state.active.status, "ACTIVE");
  assert.match(result.event, /RR=0.75/);
});

test("shadow paper trade applies stop-first when one 4H candle touches both levels", () => {
  const { emptyV28ReversalShadowState, advanceV28ReversalShadow } = sandbox.module.exports;
  const initial = emptyV28ReversalShadowState();
  initial.active = {
    id: "shadow-1", pair: "BTC", direction: "LONG", dailyDirection: "SHORT",
    signalCandleTimestamp: 1000, entryCandleTimestamp: 2000, entry: 100,
    stop: 80, target: 115, atr14: 10, trendlinePrice: 100,
    trendlineDistancePct: 0.5, stochK: 12, stochD: 10, status: "ACTIVE"
  };
  const bar = { timestamp: 2000, open: 100, high: 120, low: 70, close: 105, volume: 1 };
  const result = advanceV28ReversalShadow(initial, [bar], null);
  assert.equal(result.state.active, null);
  assert.equal(result.state.closedTrades.length, 1);
  assert.equal(result.state.closedTrades[0].status, "SL_HIT");
  assert.equal(result.state.closedTrades[0].exit, 80);
  assert.ok(result.state.closedTrades[0].netReturnPct < 0);
});
