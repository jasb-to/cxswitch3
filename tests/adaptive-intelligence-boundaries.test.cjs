const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");

const registry = fs.readFileSync("lib/adaptive/registry.ts", "utf8");
const types = fs.readFileSync("lib/adaptive/types.ts", "utf8");
const regime = fs.readFileSync("lib/adaptive/regime.ts", "utf8");
const selector = fs.readFileSync("lib/adaptive/selector.ts", "utf8");
const architecture = fs.readFileSync("docs/adaptive-intelligence-architecture.md", "utf8");

test("catalogue contains exactly the ten selected strategies and keeps them research-only", () => {
  const ids = [...registry.matchAll(/id: "([^"]+)"/g)].map(match => match[1]);
  assert.equal(ids.length, 10);
  assert.equal(new Set(ids).size, 10);
  for (const id of [
    "market-structure",
    "break-of-structure",
    "support-resistance",
    "breakout-patterns",
    "fair-value-gap",
    "supply-demand-order-blocks",
    "momentum-indicators",
    "oscillators",
    "divergence",
    "volume-analysis",
  ]) assert.ok(ids.includes(id), `Missing selected strategy: ${id}`);
  assert.match(registry, /implementationStatus: "RESEARCH_ONLY"/);
  assert.doesNotMatch(registry, /moon-phases|elliott-wave|gann-angles|harmonic-patterns/);
});

test("adaptive foundation has no dependency on V29 or Chronos", () => {
  for (const source of [types, registry, regime, selector]) {
    assert.doesNotMatch(source, /from ["'][^"']*strategy(?:\.ts)?["']/);
    assert.doesNotMatch(source, /chronos|huggingface/i);
  }
  assert.match(architecture, /Chronos-3 is optional context/);
  assert.match(architecture, /V29 remains the authoritative, unchanged benchmark/);
});

test("market regime classifier has explicit unknown and non-repainting input contracts", () => {
  assert.match(types, /confirmedRangeBreak\?: boolean/);
  assert.match(regime, /"UNKNOWN"/);
  assert.match(regime, /"BREAKOUT_ATTEMPT"/);
  assert.match(regime, /"RANGING"/);
});

test("strategy candidates are independently assessed and never winner-takes-all", () => {
  assert.match(selector, /return candidates\.map/);
  assert.doesNotMatch(selector, /\.sort\(/);
  assert.match(selector, /PAPER_ONLY/);
  assert.match(selector, /MIN_VALIDATION_SAMPLES = 30/);
  assert.match(selector, /MIN_REWARD_RISK = 1\.5/);
});

test("strategy performance is regime-aware and uses strategy-wide fallback", () => {
  assert.match(selector, /row\.regime === candidate\.regime/);
  assert.match(selector, /row\.regime === "ALL"/);
  assert.match(selector, /averageR > 0/);
  assert.match(selector, /profitFactor > 1/);
});

test("architecture documents overlap and defers the lower-priority strategy list", () => {
  assert.match(architecture, /ten-strategy registry|ten selected strategy families/);
  assert.match(architecture, /correlated features as independent votes/);
  assert.match(architecture, /moon phases/);
});

const evaluatorSource = fs.readFileSync("lib/adaptive/evaluate.ts", "utf8");
const evaluatorModule = (() => {
  const ts = require("typescript");
  const vm = require("node:vm");
  const loadTs = (path) => {
    const source = fs.readFileSync(path, "utf8");
    const output = ts.transpileModule(source, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText;
    const loaded = { exports: {} };
    const localRequire = (specifier) => specifier === "./regime"
      ? loadTs("lib/adaptive/regime.ts")
      : require(specifier);
    const loadTs = (nestedPath) => {
      const nestedSource = fs.readFileSync(nestedPath, "utf8");
      const nestedOutput = ts.transpileModule(nestedSource, {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
      }).outputText;
      const nestedModule = { exports: {} };
      new Function("require", "module", "exports", nestedOutput)(require, nestedModule, nestedModule.exports);
      return nestedModule.exports;
    };
    new Function("require", "module", "exports", output)(localRequire, loaded, loaded.exports);
    return loaded.exports;
  };
  return loadTs("lib/adaptive/evaluate.ts");
})();

test("ten-strategy evaluator only emits registered independent candidates with valid risk geometry", () => {
  const { evaluateAdaptiveStrategies } = evaluatorModule;
  const candles = Array.from({ length: 140 }, (_, i) => {
    const base = 100 + i * 0.12 + Math.sin(i / 3) * 1.8;
    const open = base - 0.25;
    const close = base + 0.25;
    return {
      timestamp: 1_700_000_000_000 + i * 4 * 60 * 60 * 1000,
      open,
      high: Math.max(open, close) + 0.45,
      low: Math.min(open, close) - 0.45,
      close,
      volume: i === 139 ? 500 : 100 + (i % 7),
    };
  });
  const result = evaluateAdaptiveStrategies({ symbol: "BTC", timeframe: "4H", candles, now: 1_800_000_000_000 });
  const allowed = new Set([
    "market-structure", "break-of-structure", "support-resistance",
    "breakout-patterns", "fair-value-gap", "supply-demand-order-blocks",
    "momentum-indicators", "oscillators", "divergence", "volume-analysis",
  ]);
  assert.equal(result.latestClosedCandleAt, candles.at(-1).timestamp);
  assert.ok(result.regime);
  for (const item of result.candidates) {
    assert.ok(allowed.has(item.strategyId), `Unexpected strategy: ${item.strategyId}`);
    assert.ok(item.setupDetected);
    assert.ok(item.confirmationDetected);
    assert.ok(item.entry > 0 && item.stop > 0 && item.target > 0);
    assert.ok(item.rewardRisk >= 1.5);
    assert.ok(item.direction === "LONG"
      ? item.stop < item.entry && item.target > item.entry
      : item.stop > item.entry && item.target < item.entry);
  }
  assert.equal(new Set(result.candidates.map(item => item.strategyId)).size, result.candidates.length);
});

test("evaluator fails closed for short histories and malformed OHLCV", () => {
  const { evaluateAdaptiveStrategies } = evaluatorModule;
  const short = evaluateAdaptiveStrategies({ symbol: "BTC", timeframe: "4H", candles: [] });
  assert.equal(short.candidates.length, 0);
  assert.match(short.skippedReason, /closed candles/);
  const candles = Array.from({ length: 60 }, (_, i) => ({
    timestamp: 1_700_000_000_000 + i * 60_000,
    open: 100, high: 101, low: 99, close: 100, volume: 10,
  }));
  candles[59].low = 102;
  const invalid = evaluateAdaptiveStrategies({ symbol: "BTC", timeframe: "1H", candles });
  assert.equal(invalid.candidates.length, 0);
  assert.match(invalid.skippedReason, /Invalid OHLCV/);
});

test("adaptive evaluators use confirmed pivots and exclude V29, Chronos and live execution", () => {
  assert.match(evaluatorSource, /confirmedPivots/);
  assert.match(evaluatorSource, /PIVOT_SIDE = 2/);
  assert.match(evaluatorSource, /Closed candle broke protected/);
  assert.doesNotMatch(evaluatorSource, /from ["'][^"']*strategy(?:\.ts)?["']/);
  assert.doesNotMatch(evaluatorSource, /placeFutures|sendorder|chronos|huggingface/i);
});

test("market adapter is public-API-only and scan keeps all unvalidated outputs paper-only", () => {
  const marketData = fs.readFileSync("lib/adaptive/market-data.ts", "utf8");
  const scan = fs.readFileSync("lib/adaptive/scan.ts", "utf8");
  assert.match(marketData, /getCandles/);
  assert.match(marketData, /c\.timestamp \+ intervalMs <= now/);
  assert.match(marketData, /for \(const rawSymbol/);
  assert.doesNotMatch(marketData, /getCurrentPrice|futuresPrivate|placeFutures|sendorder/);
  assert.match(scan, /evaluateAdaptiveStrategies/);
  assert.match(scan, /assessStrategyCandidates/);
  assert.match(scan, /performanceRows = input\.performanceRows \?\? \[\]/);
  assert.doesNotMatch(scan, /from ["'][^"']*strategy(?:\.ts)?["']/);
  assert.doesNotMatch(scan, /telegram|sendAlert|placeFutures|sendorder|chronos/i);
});

test("performance cannot unlock advisory status without explicit walk-forward validation", () => {
  assert.match(types, /validationStatus: "UNVALIDATED" \| "WALK_FORWARD_VALIDATED"/);
  assert.match(selector, /validationStatus === "WALK_FORWARD_VALIDATED"/);
  assert.match(selector, /untouched holdout validation/);
});

test("adaptive paper persistence uses a separate namespaced keyspace and idempotent writes", () => {
  const store = fs.readFileSync("lib/adaptive/store.ts", "utf8");
  assert.match(store, /cxswitch:adaptive:v1/);
  assert.match(store, /candidates:/);
  assert.match(store, /runs:/);
  assert.match(store, /nx: true/);
  assert.match(store, /PAPER_OPEN/);
  assert.doesNotMatch(store, /from ["'][^"']*state(?:\.ts)?["']/);
  assert.doesNotMatch(store, /signal_history|active_signals|trade_history|placeFutures|sendorder/i);
});

test("adaptive scan endpoint is authenticated and cannot invoke V29 or execution", () => {
  const route = fs.readFileSync("app/api/adaptive/scan/route.ts", "utf8");
  assert.match(route, /export async function POST/);
  assert.match(route, /process\.env\.CRON_SECRET/);
  assert.match(route, /authorization/);
  assert.match(route, /runAndPersistAdaptiveScan/);
  assert.doesNotMatch(route, /lib\/strategy|api\/cron|sendAlert|placeFutures|sendorder/i);
});
