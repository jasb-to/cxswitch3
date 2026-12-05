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
const { completeDailyCandles, findRecentDailyEmaCross, detectBearishChochMacd, emaSeries } = loaded.exports;

const I4 = 4 * 60 * 60 * 1000, DAY = 24 * I4;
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
  const out = [];
  let price = 100;
  for (let i = 0; i < 70; i++) {
    price += i < 28 ? 0 : i < 48 ? 0.2 : i < 60 ? -0.05 : 0.08;
    out.push(bar(i * I4, price, price + 0.3, price - 0.3, price));
  }
  const pivots = [
    [101.2,100.5,101.0],[102.0,100.8,101.7],[104.0,101.4,103.5],
    [103.0,101.8,102.2],[102.4,101.1,101.8],[103.4,102.0,103.0],
    [106.0,102.8,105.5],[104.0,103.0,103.5],[103.5,102.7,103.0],[102.9,102.3,102.5],
  ];
  for (const [high, low, close] of pivots) out.push(bar(out.length * I4, close, high, low, close));
  for (let i = 0; i < 8; i++) {
    const close = 102 - i * 0.05;
    out.push(bar(out.length * I4, close, close + 0.2, close - 0.2, close));
  }
  const last = out.at(-1);
  out[out.length - 1] = bar(last.timestamp, 101.5, 101.7, 98.5, 99);
  return out;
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

test("bullish daily EMA cross is detected only within the last three completed days", () => {
  const closes = [];
  for (let i = 0; i < 32; i++) closes.push(i < 25 ? 100 - i : 75 + (i - 25) * 8);
  const bars = dailySeries(closes);
  const cross = findRecentDailyEmaCross(bars, 3);
  assert.ok(cross);
  assert.equal(cross.direction, "BULLISH");
  assert.ok(cross.ageDays >= 0 && cross.ageDays <= 2);
});

test("crosses older than the three-day notification window are ignored", () => {
  const closes = [];
  for (let i = 0; i < 55; i++) closes.push(i < 25 ? 100 - i : 75 + (i - 25) * 2);
  assert.equal(findRecentDailyEmaCross(dailySeries(closes), 3), null);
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
