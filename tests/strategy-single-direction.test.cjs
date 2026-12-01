const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const ts = require("typescript");
require.extensions[".ts"] = (module, filename) => {
  const source = fs.readFileSync(filename, "utf8");
  const output = ts.transpileModule(source, { fileName: filename, compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText;
  module._compile(output, filename);
};
const strategy = require("../lib/strategy.ts");
const FOUR_HOURS = 4 * 60 * 60 * 1000;
const source = fs.readFileSync(require.resolve("../lib/strategy.ts"), "utf8");

function candlesFromDaily(targets, { lastDayRising = false } = {}) {
  const out = [], start = Date.UTC(2026, 0, 1);
  for (let day = 0; day < targets.length; day++) for (let slot = 0; slot < 6; slot++) {
    let close = targets[day];
    if (lastDayRising && day === targets.length - 1) close = targets[day] + slot * Math.max(0.2, targets[day] * 0.01);
    const timestamp = start + (day * 6 + slot) * FOUR_HOURS;
    out.push({ timestamp, open: close, high: close + 0.2, low: close - 0.2, close, volume: 1 });
  }
  return out;
}
function trendTargets(kind, days = 40) {
  return Array.from({ length: days }, (_, i) => {
    if (kind === "bullHigh") return i < 35 ? 100 + i * 2 : 170 + (i - 34) ** 2 * 10;
    if (kind === "bearHigh") return 600 - i * i * 0.22;
    if (kind === "bullLow") return 100 + 5 * i - 0.05 * i * i;
    if (kind === "bearLow") return 500 - 5 * i + 0.05 * i * i;
    if (kind === "bullMed") return 100 + 2 * i;
    if (kind === "bearMed") return 500 - 2 * i;
    if (i < 20) return 100 + i * 2.5;
    if (i < 35) return 147.5 - (i - 19) * 2;
    if (i < 39) return 117 + 3 * (i - 34);
    return 132;
  });
}

test("BEAR_HIGH remains a full-size SHORT regime", () => {
  const regime = strategy.computeRegime(candlesFromDaily(trendTargets("bearHigh")));
  assert.equal(regime.state, "BEAR_HIGH");
  assert.equal(regime.direction, "SHORT");
  assert.equal(regime.sizeMultiplier, 1);
});
test("BEAR_LOW is a half-size regime; daily EMA5/13 direction remains available", () => {
  const candles = candlesFromDaily(trendTargets("bearLow"));
  const regime = strategy.computeRegime(candles);
  const snapshot = strategy.getMarketSnapshot("TEST", [], candles, []);
  assert.equal(regime.state, "BEAR_LOW");
  assert.equal(regime.sizeMultiplier, 0.5);
  assert.equal(snapshot.dailyDirection, "SHORT");
});
test("BULL_LOW is a half-size regime", () => {
  const regime = strategy.computeRegime(candlesFromDaily(trendTargets("bullLow")));
  assert.equal(regime.state, "BULL_LOW");
  assert.equal(regime.sizeMultiplier, 0.5);
});
test("Weak bullish regime is half-size and retains the daily macro direction", () => {
  const chopTargets = [...Array.from({ length: 36 }, (_, i) => 100 + i * (50 / 35)), 145, 140, 135, 138];
  const candles = candlesFromDaily(chopTargets);
  const regime = strategy.computeRegime(candles);
  const snapshot = strategy.getMarketSnapshot("TEST", [], candles, []);
  assert.equal(regime.state, "BULL_LOW");
  assert.equal(regime.sizeMultiplier, 0.5);
  assert.ok(["LONG", "SHORT", null].includes(snapshot.dailyDirection));
});
test("Strong bearish regime uses full size; daily macro and 4H tactical directions remain visible", () => {
  const candles = candlesFromDaily(trendTargets("bearMed"));
  const regime = strategy.computeRegime(candles);
  const snapshot = strategy.getMarketSnapshot("TEST", [], candles, []);
  assert.equal(regime.state, "BEAR_HIGH");
  assert.equal(regime.sizeMultiplier, 1);
  assert.equal(snapshot.dailyDirection, "SHORT");
  assert.ok(["LONG", "SHORT", "NEUTRAL"].includes(snapshot.fourHTacticalDirection));
  assert.match(source, /ema\(closes,\s*5\)/);
  assert.match(source, /ema\(closes,\s*13\)/);
});

test("daily macro uses EMA8/21 and the ENTRY_1 fast direction uses EMA5/13", () => {
  const macroStart = source.indexOf("export function trend1DMacro(");
  const macroEnd = source.indexOf(String.fromCharCode(10) + "}", macroStart);
  const macro = source.slice(macroStart, macroEnd);
  const fastStart = source.indexOf("export function trend1DFast(");
  const fastEnd = source.indexOf(String.fromCharCode(10) + "}", fastStart);
  const fast = source.slice(fastStart, fastEnd);
  assert.ok(macro.includes("ema(closes, 8)"));
  assert.ok(macro.includes("ema(closes, 21)"));
  assert.ok(!macro.includes("ema(closes, 5)"));
  assert.ok(!macro.includes("ema(closes, 13)"));
  assert.ok(fast.includes("ema(closes, 5)"));
  assert.ok(fast.includes("ema(closes, 13)"));
});
test("ENTRY_1 is gated by fast daily bias, its directional trendline and Stoch extreme, not macro opposition", () => {
  assert.match(source, /entry1Eligible=!!entry1TradeDirection&&nearFast&&stochExtremeFast&&!hardCap/);
  assert.doesNotMatch(source, /entry1DailyOpposes/);
  assert.match(source, /if\(entry1Eligible&&!activePairPosition\)\{rawType="ENTRY_1";rawDirection=entry1TradeDirection;\}/);
  assert.doesNotMatch(source, /filtersPass=!!dailyTrend/);
});


test("Fast and Macro trendline distances are calculated and logged independently", () => {
  assert.match(source, /const fastTrendlineDistancePct=trendlineFast&&trendlineFast\.price>0/);
  assert.match(source, /const macroTrendlineDistancePct=trendlineMacro&&trendlineMacro\.price>0/);
  assert.match(source, /const nearFast=fastTrendlineDistancePct!==null&&Math\.abs\(fastTrendlineDistancePct\)<1\.2/);
  assert.match(source, /const nearMacro=macroTrendlineDistancePct!==null&&Math\.abs\(macroTrendlineDistancePct\)<1\.2/);
  assert.match(source, /FastTL Dist=/);
  assert.match(source, /MacroTL Dist=/);
  assert.doesNotMatch(source, /Shared 4H TL=/);
  assert.match(source, /finalType==="ENTRY_1"\?trendlineFast:trendlineMacro/);
});

test("ADD is fully removed and ENTRY_2 remains tied to the Macro trendline", () => {
  assert.doesNotMatch(source, /ADD/);
  assert.match(source, /entry2Eligible=!!macro\.direction&&nearMacro&&stochTurningMacro&&!stochExtremeMacro&&!hardCap/);
  assert.ok(source.includes("const signalTl=finalType===\"ENTRY_1\"?trendlineFast:trendlineMacro"));
});
