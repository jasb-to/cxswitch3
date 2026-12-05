const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const ts = require("typescript");
const Module = require("node:module");
const path = require("node:path");

const filename = path.resolve(__dirname, "../lib/read-only-research.ts");
const source = fs.readFileSync(filename, "utf8");
const output = ts.transpileModule(source, {
  fileName: filename,
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true }
}).outputText;
const loaded = new Module(filename, module);
loaded.filename = filename;
loaded.paths = Module._nodeModulePaths(path.dirname(filename));
loaded._compile(output, filename);
const { completeDailyCandles, calculateDailyRegimeState, detectBearishChochMacd, detectBearishChochMacdEvents, emaSeries } = loaded.exports;

const I4 = 4 * 60 * 60 * 1000, DAY = 6 * I4;
function bar(timestamp, open, high, low, close) {
  return { timestamp, open, high, low, close, volume: 100 };
}
function dailySeries(closes) {
  const candles = [];
  closes.forEach((close, dayIndex) => {
    const day = dayIndex * DAY;
    const previous = dayIndex ? closes[dayIndex - 1] : close;
    for (let j = 0; j < 6; j++) {
      const value = previous + (close - previous) * ((j + 1) / 6);
      candles.push(bar(day + j * I4, value, value * 1.002, value * 0.998, value));
    }
  });
  return candles;
}
function sampleChochBars() {
  const closes = Array(48).fill(100);
  closes.push(
    99, 96, 94, 96, 98,       // confirmed L1 at index 50
    103, 106, 110, 109, 108,  // confirmed H1 at index 55; no intervening lower pivot
    107, 106, 105, 112, 115,  // confirmed L2 at index 60
    117, 119, 120, 118, 117,  // confirmed H2 at index 65
    98                         // closed candle breaks below L2 at index 68
  );
  return closes.map((close, index) =>
    bar(index * I4, close, close + 1, close - 1, close)
  );
}

test("EMA series uses V29's first-close seed", () => {
  const values = emaSeries([10, 12, 11], 2);
  assert.equal(values.length, 3);
  assert.ok(Math.abs(values[1] - 11.333333333333334) < 1e-9);
});

test("daily aggregator excludes an incomplete UTC day", () => {
  const full = dailySeries(Array(30).fill(100));
  assert.equal(completeDailyCandles(full).length, 30);
  assert.equal(completeDailyCandles(full.slice(0, -1)).length, 29);
});

test("regime state records the latest direction and a cross inside the 30-day window", () => {
  const closes = [];
  for (let i = 0; i < 60; i++) closes.push(i < 35 ? 100 - i : 65 + (i - 35) * 8);
  const state = calculateDailyRegimeState(dailySeries(closes));
  assert.equal(state.direction, "BULLISH");
  assert.equal(state.crossHistoryAvailable, true);
  assert.equal(state.crossedLast30Days, true);
  assert.equal(state.mostRecentCrossDirection, "BULLISH");
  assert.ok(state.mostRecentCrossTimestamp);
  assert.ok(state.currentEma8 > state.currentEma21);
});

test("regime state retains an older cross date but marks the last-30-day flag false", () => {
  const closes = [];
  for (let i = 0; i < 70; i++) closes.push(i < 25 ? 100 - i : 75 + (i - 25) * 2);
  const state = calculateDailyRegimeState(dailySeries(closes));
  assert.equal(state.crossHistoryAvailable, true);
  assert.equal(state.crossedLast30Days, false);
  assert.equal(state.mostRecentCrossDirection, "BULLISH");
  assert.ok(state.mostRecentCrossTimestamp);
});

test("regime cross status is unknown when the candle window cannot cover 30 days", () => {
  const closes = Array.from({ length: 25 }, (_, i) => 100 - i);
  const state = calculateDailyRegimeState(dailySeries(closes));
  assert.equal(state.direction, "BEARISH");
  assert.equal(state.crossHistoryAvailable, false);
  assert.equal(state.crossedLast30Days, null);
});

test("regime state logging has no Telegram alert or trade-gating path", () => {
  assert.ok(source.includes('from("regime_log")'));
  assert.doesNotMatch(source, /sendRegimeAlert|claimRegimeCross|TELEGRAM_BOT_TOKEN/);
});

test("insufficient CHoCH candle history fails closed", () => {
  assert.equal(detectBearishChochMacd("BTC", sampleChochBars().slice(0, 25)), null);
});

test("invalid OHLC fails closed", () => {
  const bars = sampleChochBars();
  const last = bars.length - 1;
  bars[last] = { ...bars[last], high: -1 };
  assert.equal(detectBearishChochMacd("BTC", bars), null);
});

test("MACD contraction requires three descending positive histogram bars", () => {
  const { isMacdHistogramContracting } = loaded.exports;
  assert.equal(isMacdHistogramContracting([5,4,3,2,1], 4), true);
  assert.equal(isMacdHistogramContracting([5,4,3,-1,-2], 4), false);
  assert.equal(isMacdHistogramContracting([5,4,4,3,2], 4), false);
  assert.equal(isMacdHistogramContracting([5,4,3], 2), false);
});

test("CHoCH detector emits only a close break with a prior positive contracting MACD histogram", () => {
  const event = detectBearishChochMacd("BTC", sampleChochBars());
  assert.ok(event, "synthetic bullish structure should produce one bearish CHoCH event");
  assert.ok(event.close < event.brokenLevel);
  assert.ok(event.macdHistogramBeforeBreak[0] > event.macdHistogramBeforeBreak[1]);
  assert.ok(event.macdHistogramBeforeBreak[1] > event.macdHistogramBeforeBreak[2]);
  assert.ok(event.macdHistogramBeforeBreak[2] > 0);
  const events = detectBearishChochMacdEvents("BTC", sampleChochBars());
  assert.equal(events.at(-1).signalTimestamp, event.signalTimestamp);
});
