const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const ts = require("typescript");

require.extensions[".ts"] = (module, filename) => {
  const source = fs.readFileSync(filename, "utf8");
  const output = ts.transpileModule(source, {
    fileName: filename,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true
    }
  }).outputText;
  module._compile(output, filename);
};

const { buildAssetMarketContext } = require("../lib/market-intelligence.ts");

function bar(timestamp, open, high, low, close, volume = 100) {
  return { timestamp, open, high, low, close, volume };
}

test("market context measures closed-candle close location and relative volume without gating", () => {
  const start = Date.UTC(2026, 0, 1);
  const candles = Array.from({ length: 24 }, (_, i) =>
    bar(start + i * 4 * 60 * 60 * 1000, 100, 110, 90, 100 + i * 0.1, 100)
  );
  candles[23] = bar(start + 23 * 4 * 60 * 60 * 1000, 100, 108, 89, 105, 200);
  const original = JSON.stringify(candles);

  const result = buildAssetMarketContext(candles, 105, "LONG", candles, 15);

  assert.equal(result.latestCandleDirection, "BULLISH");
  assert.equal(result.previousCandleDirection, "BULLISH");
  assert.ok(result.latestCandleCloseChangePct > 0);
  assert.ok(result.previousCandleCloseLocationPct > 0);
  assert.ok(Math.abs(result.latestCandleCloseLocationPct - (16 / 19) * 100) < 0.001);
  assert.equal(result.relativeVolume4h, 2);
  assert.equal(result.volumeCondition, "EXPANDING");
  assert.equal(result.sweptPreviousLowAndReclaimed, true);
  assert.equal(result.sweptPreviousHighAndRejected, false);
  assert.equal(result.completedDailyDirection, "LONG");
  assert.equal(JSON.stringify(candles), original, "analysis must not mutate source candles");
});

test("partial UTC days are excluded from developing daily EMA context", () => {
  const start = Date.UTC(2026, 0, 1);
  const candles = Array.from({ length: 21 * 6 + 5 }, (_, i) =>
    bar(start + i * 4 * 60 * 60 * 1000, 100, 102, 98, 100 + i * 0.01, 100)
  );

  const result = buildAssetMarketContext(candles, 101, "LONG");

  assert.equal(result.dailyEma8Live, null);
  assert.equal(result.dailyEma21Live, null);
  assert.equal(result.developingDailyDirection, "UNAVAILABLE");
  assert.equal(result.dailyCondition, "UNAVAILABLE");
});

test("insufficient candle history reports unavailable volume and liquidity context", () => {
  const candles = [
    bar(Date.UTC(2026, 0, 1), 100, 102, 98, 101, 100),
    bar(Date.UTC(2026, 0, 1, 4), 101, 103, 99, 102, 100)
  ];

  const result = buildAssetMarketContext(candles, 102, "LONG");

  assert.equal(result.relativeVolume4h, null);
  assert.equal(result.volumeCondition, "UNAVAILABLE");
  assert.equal(result.nearestSupport, null);
  assert.equal(result.nearestResistance, null);
  assert.equal(result.bounceAssessment, "NO_BOUNCE");
});

test("BTC 4H momentum and lower-high/lower-low structure are reported separately", () => {
  const start = Date.UTC(2026, 0, 1);
  const asset = Array.from({ length: 8 }, (_, i) =>
    bar(start + i * 4 * 60 * 60 * 1000, 100, 102, 98, 100, 100)
  );
  const btc = Array.from({ length: 4 }, (_, i) =>
    bar(start + i * 4 * 60 * 60 * 1000, 100 - i, 102 - i, 98 - i, 100 - i, 100)
  );

  const result = buildAssetMarketContext(asset, 100, "LONG", btc, 50);

  assert.ok(result.btcFourHourMomentumPct < 0);
  assert.equal(typeof result.btcLowerHighsLowerLows, "boolean");
});


test("JARVIS and market context are observational and cannot veto V29", () => {
  const cron = fs.readFileSync("app/api/cron/route.ts", "utf8");
  const telegram = fs.readFileSync("lib/telegram.ts", "utf8");
  assert.doesNotMatch(cron, /reason=jarvis_veto|status:"jarvis_veto"/);
  assert.match(cron, /marketIntelligence:macroMarketContext/);
  assert.match(cron, /marketContext:assetContext/);
  assert.match(cron, /try\{\s*assetContext=buildAssetMarketContext/);
  assert.match(cron, /catch\(contextError\)/);
  assert.match(cron, /catch\(reviewError\)/);
  assert.match(telegram, /MARKET CONTEXT · ADVISORY ONLY/);
});
