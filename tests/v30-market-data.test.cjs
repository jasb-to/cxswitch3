const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const ts = require("typescript");
require.extensions[".ts"] = (module, filename) => {
  const source = fs.readFileSync(filename, "utf8");
  const output = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  module._compile(output, filename);
};
const { fetchV30MarketData } = require("../lib/v30/market-data.ts");

const HOUR = 60 * 60 * 1000;

test("V30 Binance adapter builds aligned closed 1H, 4H and 1D candles from one venue", async () => {
  const originalFetch = global.fetch;
  const now = Date.UTC(2026, 11, 26, 0, 0, 0);
  const start = now - 60 * 24 * HOUR;
  const allRows = Array.from({ length: 60 * 24 }, (_, i) => {
    const timestamp = start + i * HOUR;
    const close = 100 + i * 0.01;
    return [timestamp, String(close - 0.01), String(close + 0.1), String(close - 0.1),
      String(close), "100", timestamp + HOUR - 1, "0", 10, "60"];
  });
  global.fetch = async (input) => {
    const url = new URL(String(input));
    const cursor = Number(url.searchParams.get("startTime"));
    const end = Number(url.searchParams.get("endTime"));
    const rows = allRows.filter(row => row[0] >= cursor && row[0] <= end).slice(0, 1000);
    return new Response(JSON.stringify(rows), { status: 200, headers: { "Content-Type": "application/json" } });
  };
  try {
    const result = await fetchV30MarketData("BTC", { now, lookbackDays: 60 });
    assert.equal(result.status, "READY");
    assert.equal(result.snapshot.candles1h.length, 1440);
    assert.equal(result.snapshot.candles4h.length, 360);
    assert.equal(result.snapshot.candles1d.length, 60);
    assert.equal(result.snapshot.candles1h.at(-1).timestamp + HOUR, now);
    assert.equal(result.snapshot.candles4h.at(-1).timestamp % (4 * HOUR), 0);
    assert.equal(result.snapshot.candles1d.at(-1).timestamp % (24 * HOUR), 0);
    assert.equal(result.snapshot.candles1h.at(-1).takerBuyVolume, 60);
  } finally {
    global.fetch = originalFetch;
  }
});

test("V30 market adapter rejects unsupported lookback windows", async () => {
  await assert.rejects(() => fetchV30MarketData("BTC", { lookbackDays: 30 }), /60–120 day lookback/);
});
