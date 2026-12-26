const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const ts = require("typescript");

class FakeRedis {
  static values = new Map();
  async get(key) { return FakeRedis.values.has(key) ? structuredClone(FakeRedis.values.get(key)) : null; }
  async set(key, value, options = {}) {
    if (options.nx && FakeRedis.values.has(key)) return null;
    FakeRedis.values.set(key, structuredClone(value));
    return "OK";
  }
}

function loadStore() {
  const source = fs.readFileSync("lib/adaptive/store.ts", "utf8");
  const output = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const loaded = { exports: {} };
  const localRequire = (specifier) => {
    if (specifier === "../supabase-kv") return { Redis: FakeRedis };
    if (specifier === "./scan") return { runAdaptiveScan: async () => { throw new Error("not used in this test"); } };
    return require(specifier);
  };
  new Function("require", "module", "exports", output)(localRequire, loaded, loaded.exports);
  return loaded.exports;
}

function assessment({ id, strategyId, direction = "LONG", entry = 100, stop = 95, target = 110 }) {
  return {
    candidate: {
      id, strategyId, symbol: "BTC", timeframe: "4H", direction,
      regime: "TRENDING_UP", setupDetected: true, confirmationDetected: true,
      entry, stop, target, rewardRisk: 2, evidence: ["test"], detectedAt: 1_700_000_000_000,
      entryCandleAt: 1_700_000_000_000,
    },
    performance: null, confidence: "UNVALIDATED", historicalWinRate: null,
    historicalAverageR: null, rankScore: 0, status: "CONFIRMED",
    deliveryMode: "PAPER_ONLY", reasons: [],
  };
}

function scan(scannedAt, assessments, lifecycleCandles) {
  return {
    scannedAt, timeframe: "4H", totalCandidates: assessments.length, advisoryEligible: 0,
    symbols: [{
      symbol: "BTC", marketStatus: "READY", latestClosedCandleAt: lifecycleCandles.at(-1)?.timestamp ?? null,
      regime: "TRENDING_UP", candidateCount: assessments.length, assessments, lifecycleCandles,
    }],
  };
}

const baseTime = 1_700_000_000_000;
const candle = (timestamp, { open = 100, high = 104, low = 98, close = 102 } = {}) => ({
  timestamp, open, high, low, close, volume: 100,
});

test("paper lifecycle resolves target, stop-first ambiguity, and aggregates regime performance", async () => {
  FakeRedis.values.clear();
  const { AdaptiveStore } = loadStore();
  const store = new AdaptiveStore();
  const winner = assessment({ id: "momentum-indicators:BTC:4H:LONG:" + baseTime, strategyId: "momentum-indicators" });
  const loser = assessment({ id: "market-structure:BTC:4H:LONG:" + baseTime, strategyId: "market-structure", stop: 99 });

  await store.saveScan(scan(baseTime + 1, [winner, loser], [candle(baseTime)]));
  const next = baseTime + 4 * 60 * 60 * 1000;
  await store.saveScan(scan(next + 1, [], [
    candle(baseTime),
    candle(next, { open: 100, high: 111, low: 97, close: 108 }),
  ]));

  const winRecord = await store.getPaperCandidate(winner.candidate.id);
  const lossRecord = await store.getPaperCandidate(loser.candidate.id);
  assert.equal(winRecord.status, "PAPER_WIN");
  assert.equal(winRecord.resolutionReason, "TARGET");
  assert.equal(winRecord.outcomeR, 2);
  assert.equal(lossRecord.status, "PAPER_LOSS");
  assert.equal(lossRecord.outcomeR, -1);

  const summary = await store.getPaperSummary();
  assert.equal(summary.matured, 2);
  assert.equal(summary.losses, 1);
  assert.equal(summary.wins, 1);
  assert.equal(summary.open, 0);
  assert.equal(summary.performanceRows.length, 4, "each strategy gets regime-specific and ALL aggregates");
  assert.ok(summary.performanceRows.every(row => row.validationStatus === "UNVALIDATED"));
});

test("paper lifecycle records a target win when only target is reached", async () => {
  FakeRedis.values.clear();
  const { AdaptiveStore } = loadStore();
  const store = new AdaptiveStore();
  const candidate = assessment({ id: "divergence:BTC:4H:LONG:" + baseTime, strategyId: "divergence" });
  await store.saveScan(scan(baseTime + 1, [candidate], [candle(baseTime)]));
  const next = baseTime + 4 * 60 * 60 * 1000;
  await store.saveScan(scan(next + 1, [], [
    candle(baseTime),
    candle(next, { open: 101, high: 111, low: 99, close: 109 }),
  ]));
  const record = await store.getPaperCandidate(candidate.candidate.id);
  assert.equal(record.status, "PAPER_WIN");
  assert.equal(record.resolutionReason, "TARGET");
  assert.equal(record.outcomeR, 2);
});

test("repeated scans do not duplicate candidates or reprocess the same closed candle", async () => {
  FakeRedis.values.clear();
  const { AdaptiveStore } = loadStore();
  const store = new AdaptiveStore();
  const candidate = assessment({ id: "oscillators:BTC:4H:LONG:" + baseTime, strategyId: "oscillators" });
  const first = await store.saveScan(scan(baseTime + 1, [candidate], [candle(baseTime)]));
  const second = await store.saveScan(scan(baseTime + 2, [candidate], [candle(baseTime)]));
  assert.equal(first.candidatesInserted, 1);
  assert.equal(second.candidatesInserted, 0);
  assert.equal(second.outcomesUpdated, 0);
  assert.equal((await store.getPaperSummary()).open, 1);
});

test("paper candidates expire after thirty closed candles and retain signed mark-to-close R", async () => {
  FakeRedis.values.clear();
  const { AdaptiveStore } = loadStore();
  const store = new AdaptiveStore();
  const candidate = assessment({ id: "volume-analysis:BTC:4H:LONG:" + baseTime, strategyId: "volume-analysis" });
  await store.saveScan(scan(baseTime + 1, [candidate], [candle(baseTime)]));
  const laterCandles = Array.from({ length: 30 }, (_, index) => candle(
    baseTime + (index + 1) * 4 * 60 * 60 * 1000,
    { open: 100, high: 103, low: 98, close: 101 },
  ));
  const last = laterCandles.at(-1);
  await store.saveScan(scan(last.timestamp + 1, [], [candle(baseTime), ...laterCandles]));
  const record = await store.getPaperCandidate(candidate.candidate.id);
  assert.equal(record.status, "PAPER_EXPIRED");
  assert.equal(record.resolutionReason, "TIME_EXPIRY");
  assert.equal(record.barsObserved, 30);
  assert.equal(record.outcomeR, 0.2);
  const summary = await store.getPaperSummary();
  assert.equal(summary.expired, 1);
  assert.equal(summary.open, 0);
});
