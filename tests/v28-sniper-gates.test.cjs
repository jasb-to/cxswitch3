const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const strategy = fs.readFileSync("lib/strategy.ts", "utf8");
const cron = fs.readFileSync("app/api/cron/route.ts", "utf8");
const dashboard = fs.readFileSync("app/page.tsx", "utf8");
const jarvis = fs.readFileSync("lib/jarvis.ts", "utf8");
const version = fs.readFileSync("lib/version.ts", "utf8");
const replay = fs.readFileSync("scripts/minimal-ema-stoch-replay.mjs", "utf8");
const workflow = fs.readFileSync(".github/workflows/cxswitch-ci.yml", "utf8");
const state = fs.readFileSync("lib/state.ts", "utf8");
const telegram = fs.readFileSync("lib/telegram.ts", "utf8");

function section(source, start, end) {
  const a = source.indexOf(start);
  const b = end ? source.indexOf(end, a) : source.length;
  assert.notEqual(a, -1);
  assert.notEqual(b, -1);
  return source.slice(a, b);
}
const entry = section(strategy, "export function generateSignal(", "/** Reprice a candidate");
const fill = section(strategy, "export function applyNext4HOpenFill(", "// --- MARKET SNAPSHOT ---");
const validity = section(strategy, "export function isSignalStillValid(", "export function filterExpiredSignals(");
const management = strategy.slice(strategy.indexOf("export function shouldHold("));

test("V29 uses only completed UTC daily candles for EMA8/21", () => {
  const daily = section(strategy, "function aggregateTo1D(", "// --- FIND PIVOTS ---");
  assert.match(daily, /filter\(bars => bars\.length === 6\)/);
  assert.match(entry, /trend1DMacro\(daily\)/);
  assert.match(entry, /daily EMA8\/21/);
});

test("V29 entry is the closed 4H directional Stoch RSI extreme without trendline or K/D cross gates", () => {
  assert.match(entry, /direction==="LONG"\?st\.k<20:direction==="SHORT"\?st\.k>80/);
  assert.doesNotMatch(entry, /getTrendline|isHysteresisBlocked|isExhaustionBlocked|correlationCapBlocked|hardCap/);
  assert.doesNotMatch(entry, /st\.k\s*[<>]=?\s*st\.d/);
});

test("V29 uses 2x ATR stop and 5x ATR single target (2.5R)", () => {
  assert.match(entry, /price-2\*volatility:price\+2\*volatility/);
  assert.ok(strategy.includes("const TARGET_ATR_MULTIPLIER = 5;"));
  assert.ok(entry.includes("price+TARGET_ATR_MULTIPLIER*volatility"));
  assert.ok(entry.includes("price-TARGET_ATR_MULTIPLIER*volatility"));
  assert.match(entry, /tp1:target,tp2:target,rr:2\.5/);
  assert.match(fill, /nextOpen-2\*volatility:nextOpen\+2\*volatility/);
  assert.match(fill, /nextOpen\+TARGET_ATR_MULTIPLIER\*volatility:nextOpen-TARGET_ATR_MULTIPLIER\*volatility/);
  assert.match(fill, /signal\.tp1=target;signal\.tp2=target;signal\.rr=2\.5/);
});

test("V29 fill is repriced from Kraken's next 4H candle open before dispatch", () => {
  assert.match(cron, /applyNext4HOpenFill\(candidateSignal,c4,nextCandle\.open\)/);
  assert.match(cron, /getLive4HCandle\(pair\)/);
  assert.match(cron, /next_4h_open_unavailable/);
  assert.match(cron, /next_4h_candle_already_touched_stop_or_target/);
});

test("V29 positions exit only at the fixed stop or single target", () => {
  assert.match(validity, /reason:"sl_hit"/);
  assert.match(validity, /reason:"tp_hit"/);
  assert.doesNotMatch(validity, /expired_ttl|missed_entry|24\*60\*60/);
  assert.match(management, /postEntryBars/);
  assert.doesNotMatch(management, /dailyReversed|stochRsi|ema5|ema13/);
});

test("V29 stop/target management checks closed 4H OHLC and applies stop-first ordering", () => {
  assert.match(management, /postEntryBars/);
  assert.match(management, /targetTouched/);
  assert.ok(management.indexOf("if(stopTouched)") < management.indexOf("if(targetTouched)"));
  assert.match(cron, /bar\.low<=stop/);
  assert.match(cron, /bar\.high>=tp2/);
  assert.match(cron, /const exitPrice=stop/);
  assert.match(cron, /const exitPrice=tp2/);
});

test("V29 cron has no live momentum veto, hysteresis commit or recent-exit cooldown", () => {
  assert.doesNotMatch(cron, /liveMomentumOpposes\(pair/);
  assert.doesNotMatch(cron, /setHysteresis\(signal\.pair/);
  assert.doesNotMatch(cron, /setExhaustionLock\(signal\.pair/);
  assert.doesNotMatch(cron, /recent_exit_cooldown/);
});

test("dashboard keeps V29 setup watch inside a simplified Position & Forecast Overlay", () => {
  assert.ok(dashboard.includes("Position &amp; Forecast Overlay"));
  assert.ok(dashboard.includes("TOKEN MARKET READ · V29 SETUP WATCH"));
  assert.ok(dashboard.includes("Progressive market read"));
  assert.ok(!dashboard.includes("Global market context · advisory only"));
  assert.ok(!dashboard.includes("Historical intelligence replay"));
  assert.ok(dashboard.includes("Progressive market intelligence"));
  assert.ok(dashboard.includes("grid-cols-2 gap-1.5 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-6"));
  assert.ok(!dashboard.includes("Strategy & indicators"));
  assert.ok(dashboard.includes("latestTradeHistory=sortedHistory.filter(h=>h.status!==\"OBSERVATION\").slice(0,25)"));
  assert.ok(dashboard.includes("setupActivityHistory=sortedHistory.filter(h=>h.status===\"OBSERVATION\")"));
  assert.ok(dashboard.includes("historyRows.map((h,i)=>"));
  assert.doesNotMatch(dashboard, /RISK MODEL|2× ATR STOP|5× ATR SINGLE TARGET/);
  assert.doesNotMatch(telegram, /TP2 HIT/);
  assert.match(telegram, /TARGET HIT —/);
});

test("Jarvis is advisory and its narrative is based on daily EMA8/21 plus 4H Stoch K", () => {
  assert.match(jarvis, /V29 SIMPLE management is price-only/);
  assert.match(jarvis, /Stoch K/);
  assert.doesNotMatch(jarvis, /liveTrendlineDistancePct|trendline proximity|V28 trendline/);
});

test("V29 entry candle timestamp survives compact active-state persistence", () => {
  assert.match(strategy, /entryCandleTimestamp:candleTimestamp/);
  assert.match(state, /entryCandleTimestamp\?: number/);
  assert.match(state, /delete stored\.context/);
  assert.match(cron, /entryCandleTimestamp:signal\.entryCandleTimestamp\?\?signal\.context\?\.closed4hTimestamp/);
  assert.match(management, /s\.entryCandleTimestamp\?\?s\.context\?\.closed4hTimestamp/);
});

test("V29 replay mirrors the production entry, next-open fill and fixed 2x/5x ATR exits", () => {
  assert.ok(replay.includes("export function evaluateV29Entry"));
  assert.ok(replay.includes("filter(bars => bars.length === 6)"));
  assert.ok(replay.includes("currentK < 20"));
  assert.ok(replay.includes("currentK > 80"));
  assert.ok(replay.includes("currentK > previousK"));
  assert.ok(replay.includes("currentK < previousK"));
  assert.ok(replay.includes("const structuralReady = !!pivot || !!macd;"));
  assert.ok(replay.includes("fillPrice = next.open"));
  assert.ok(replay.includes("const STOP_ATR_MULTIPLIER = 2;"));
  assert.ok(replay.includes("const TARGET_ATR_MULTIPLIER = 5;"));
  assert.ok(replay.includes("perPairOutOfSample"));
  assert.ok(replay.includes(".sort((a, b) => a.entryTimestamp - b.entryTimestamp)"));
  assert.ok(replay.includes("not portfolio returns or portfolio drawdown"));
  assert.ok(replay.includes("if (stopHit)"));
  assert.ok(replay.includes("else if (targetHit)"));
  assert.ok(workflow.includes("Run exact production V29 historical replay"));
  assert.ok(workflow.includes("artifacts/minimal-ema-stoch-replay.json"));
});

test("application identifies itself as V29 and publishes its 5x ATR target", () => {
  assert.match(strategy, /CURRENT_SIGNAL_VERSION = 29/);
  assert.match(version, /CXSWITCH_VERSION = 29/);
  assert.match(version, /5x ATR SINGLE TARGET \(2\.5R\)/);
});
