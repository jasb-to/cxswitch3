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

const source = fs.readFileSync("lib/strategy.ts", "utf8");
const {
  EXHAUSTION_VETO_ENABLED,
  getStochTurnVetoReason,
  stochRsi
} = require("../lib/strategy.ts");

test("feature flag defaults off and preserves both would-fire and would-veto V29 cases", () => {
  assert.equal(EXHAUSTION_VETO_ENABLED, false);
  // A valid turn and an invalid turn both pass through unchanged while disabled.
  assert.equal(getStochTurnVetoReason("SHORT", 85, 90, 88, false), null);
  assert.equal(getStochTurnVetoReason("SHORT", 85, 80, 88, false), null);
  assert.equal(getStochTurnVetoReason("LONG", 15, 10, 12, false), null);
  assert.equal(getStochTurnVetoReason("LONG", 15, 20, 12, false), null);
});

test("SHORT turn confirmation: allowed only when K is below D and previous K", () => {
  assert.equal(getStochTurnVetoReason("SHORT", 85, 90, 88, true), null);
  assert.equal(getStochTurnVetoReason("SHORT", 85, 80, 88, true), "no_bearish_turn");
  assert.equal(getStochTurnVetoReason("SHORT", 85, 90, 82, true), "no_bearish_turn");
});

test("SHORT missing previous K fails safe before evaluating turn", () => {
  assert.equal(getStochTurnVetoReason("SHORT", 85, 90, null, true), "turn_data_missing");
  assert.equal(getStochTurnVetoReason("SHORT", 85, 90, 88, true, false), "turn_data_missing");
});

test("LONG turn confirmation: allowed only when K is above D and previous K", () => {
  assert.equal(getStochTurnVetoReason("LONG", 15, 10, 12, true), null);
  assert.equal(getStochTurnVetoReason("LONG", 15, 20, 12, true), "no_bullish_turn");
  assert.equal(getStochTurnVetoReason("LONG", 15, 10, 18, true), "no_bullish_turn");
});

test("LONG missing previous K fails safe before evaluating turn", () => {
  assert.equal(getStochTurnVetoReason("LONG", 15, 10, null, true), "turn_data_missing");
  assert.equal(getStochTurnVetoReason("LONG", 15, 10, 12, true, false), "turn_data_missing");
});

test("K, D and prevK are returned from one smoothed series with no candle offset", () => {
  const closes = Array.from({ length: 180 }, (_, i) =>
    100 + i * 0.08 + Math.sin(i * 0.71) * 4 + Math.cos(i * 0.19) * 1.7
  );
  const st = stochRsi(closes);
  assert.ok(st.kSeries.length > 2);
  assert.equal(st.k, st.kSeries.at(-1));
  assert.equal(st.prevK, st.kSeries.at(-2));
  // The last K is aligned to the final close; the preceding K is aligned
  // to the immediately preceding close in this uninterrupted 4H series.
  assert.equal(st.kSeries.length, closes.length - 29);
});

test("the entry trigger remains strict at K=80 and K=20 boundaries", () => {
  const generateStart = source.indexOf("export function generateSignal(");
  const generateEnd = source.indexOf("\nexport function ", generateStart + 20);
  const generate = source.slice(generateStart, generateEnd);
  const match = generate.match(/const extreme=(direction==="LONG"\?st\.k<20:direction==="SHORT"\?st\.k>80:false);/);
  assert.ok(match, "production strict trigger expression must remain unchanged");
  const isExtreme = new Function("direction", "st", "return " + match[1].slice("const extreme=".length, -1) + ";");
  assert.equal(isExtreme("SHORT", { k: 80 }), false);
  assert.equal(isExtreme("SHORT", { k: 80.1 }), true);
  assert.equal(isExtreme("LONG", { k: 20 }), false);
  assert.equal(isExtreme("LONG", { k: 19.9 }), true);
});

test("flag-off path wraps the optional guard and leaves stops/targets untouched", () => {
  const generateStart = source.indexOf("export function generateSignal(");
  const generateEnd = source.indexOf("\nexport function ", generateStart + 20);
  const generate = source.slice(generateStart, generateEnd);
  assert.match(generate, /if\(EXHAUSTION_VETO_ENABLED\)\{/);
  assert.match(generate, /bars\.every\(\(bar,index\)=>index===0\|\|bar\.timestamp-bars\[index-1\]\.timestamp===4\*60\*60\*1000\)/);
  assert.match(generate, /const stop=direction==="LONG"\?price-2\*volatility:price\+2\*volatility/);
  assert.match(generate, /const target=direction==="LONG"\?price\+TARGET_ATR_MULTIPLIER\*volatility:price-TARGET_ATR_MULTIPLIER\*volatility/);
  assert.match(generate, /debug\.push\("\[CONFIG\] exhaustion_veto_enabled="\+EXHAUSTION_VETO_ENABLED\)/);
});
