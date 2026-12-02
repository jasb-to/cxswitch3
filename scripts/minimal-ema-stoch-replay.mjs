#!/usr/bin/env node
/**
 * Minimal EMA + Stoch RSI Kraken replay.
 *
 * Entry: daily EMA8/21 direction + closed 4H Stoch RSI K extreme.
 * Exit: fixed 2x ATR stop / 4x ATR target only.
 * Deliberately excludes trendlines, K/D crosses, EMA5/13 management,
 * daily-reversal exits, Stoch exits, hysteresis, exhaustion locks,
 * R:R gates, partial take-profits and sizing.
 *
 * Read-only public Kraken Spot OHLC. No credentials or trading actions.
 */
import fs from "node:fs";

const API = "https://api.kraken.com/0/public";
const INTERVAL_MS = 4 * 60 * 60 * 1000;
const SYMBOLS = ["BTC", "ETH", "SOL", "HYPE", "DOGE", "LINK", "ZEC", "VIRTUAL", "NEAR", "SUI"];
const COST_BPS = [0, 10, 20, 40];
const TARGET_ATR_MULTIPLIER = 4;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const mean = xs => xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0;

async function getJson(url) {
  let error;
  for (let i = 0; i < 4; i++) {
    try {
      const response = await fetch(url, { headers: { "User-Agent": "CXSwitch-Minimal-Replay/1.0" }, signal: AbortSignal.timeout(20000) });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const json = await response.json();
      if (json.error?.length) throw new Error(json.error.join(", "));
      return json.result;
    } catch (e) { error = e; if (i < 3) await sleep(1500 * (i + 1)); }
  }
  throw error;
}
function ema(xs, period) {
  if (!xs.length) return [];
  const a = 2 / (period + 1), out = [xs[0]];
  for (let i = 1; i < xs.length; i++) out.push(xs[i] * a + out[i - 1] * (1 - a));
  return out;
}
function dailyBars(candles) {
  const groups = new Map();
  for (const c of candles) {
    const d = new Date(c.timestamp), key = `${d.getUTCFullYear()}-${d.getUTCMonth()}-${d.getUTCDate()}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(c);
  }
  // Only use complete UTC days (six closed 4H candles). Never let a
  // developing daily candle move the EMA8/21 direction during the day.
  return [...groups.values()].filter(bars => bars.length === 6).map(bars => ({
    timestamp: bars[0].timestamp, open: bars[0].open,
    high: Math.max(...bars.map(x => x.high)), low: Math.min(...bars.map(x => x.low)),
    close: bars.at(-1).close, volume: bars.reduce((s, x) => s + x.volume, 0)
  }));
}
function dailyDirection(candles) {
  const daily = dailyBars(candles);
  if (daily.length < 25) return null;
  const closes = daily.map(x => x.close), e8 = ema(closes, 8).at(-1), e21 = ema(closes, 21).at(-1);
  return e8 > e21 ? "LONG" : e8 < e21 ? "SHORT" : null;
}
function rsiSeries(closes, period = 14) {
  if (closes.length < period + 1) return [];
  let gain = 0, loss = 0;
  for (let i = 1; i <= period; i++) {
    const change = closes[i] - closes[i - 1];
    if (change > 0) gain += change; else loss += Math.abs(change);
  }
  gain /= period; loss /= period;
  const initial = loss === 0 ? 100 : 100 - 100 / (1 + gain / loss);
  const out = [Math.round(initial * 10) / 10];
  for (let i = period + 1; i < closes.length; i++) {
    const change = closes[i] - closes[i - 1];
    gain = (gain * 13 + Math.max(change, 0)) / 14;
    loss = (loss * 13 + Math.max(-change, 0)) / 14;
    const value = loss === 0 ? 100 : 100 - 100 / (1 + gain / loss);
    out.push(Math.round(value * 10) / 10);
  }
  return out;
}
function stochK(closes) {
  const rsi = rsiSeries(closes);
  if (rsi.length < 16) return 50;
  const raw = [];
  for (let i = 13; i < rsi.length; i++) {
    const window = rsi.slice(i - 13, i + 1), lo = Math.min(...window), hi = Math.max(...window);
    raw.push(hi === lo ? 50 : (rsi[i] - lo) / (hi - lo) * 100);
  }
  const smoothed = [];
  for (let i = 2; i < raw.length; i++) smoothed.push(mean(raw.slice(i - 2, i + 1)));
  return smoothed.length ? Math.round(smoothed.at(-1) * 10) / 10 : 50;
}
function atr(candles, period = 14) {
  const tr = [];
  for (let i = Math.max(1, candles.length - period); i < candles.length; i++) {
    const c = candles[i], p = candles[i - 1];
    tr.push(Math.max(c.high - c.low, Math.abs(c.high - p.close), Math.abs(c.low - p.close)));
  }
  return mean(tr);
}
const pct = (direction, entry, exit) => (direction === "LONG" ? exit - entry : entry - exit) / entry * 100;

function metrics(trades, bps) {
  const rs = trades.map(t => t.grossPct - bps / 100), wins = rs.filter(x => x > 0), losses = rs.filter(x => x < 0);
  const gw = wins.reduce((s, x) => s + x, 0), gl = -losses.reduce((s, x) => s + x, 0);
  let equity = 0, peak = 0, maxDrawdown = 0;
  for (const r of rs) { equity += r; peak = Math.max(peak, equity); maxDrawdown = Math.max(maxDrawdown, peak - equity); }
  return {
    trades: rs.length, wins: wins.length, losses: losses.length,
    winRatePct: rs.length ? +(wins.length / rs.length * 100).toFixed(2) : null,
    expectancyPctPerTrade: rs.length ? +mean(rs).toFixed(4) : null,
    profitFactor: gl ? +(gw / gl).toFixed(3) : gw ? "Infinity" : null,
    averageWinPct: wins.length ? +mean(wins).toFixed(3) : null,
    averageLossPct: losses.length ? +mean(losses).toFixed(3) : null,
    maxDrawdownTradePct: +maxDrawdown.toFixed(2),
    netTradeReturnPct: +rs.reduce((s, x) => s + x, 0).toFixed(2)
  };
}
function dailyContext(candles) {
  const daily = dailyBars(candles);
  if (daily.length < 25) return null;
  const closes = daily.map(x => x.close);
  const e8s = ema(closes, 8), e21s = ema(closes, 21);
  const e8 = e8s.at(-1), e21 = e21s.at(-1), e8Prev = e8s.at(-2);
  const dAtr = atr(daily);
  const e5 = ema(closes, 5).at(-1), e13 = ema(closes, 13).at(-1);
  return { direction: e8 > e21 ? "LONG" : e8 < e21 ? "SHORT" : null,
    fastDirection: e5 > e13 ? "LONG" : e5 < e13 ? "SHORT" : null,
    slopeDirection: e8 > e8Prev ? "LONG" : e8 < e8Prev ? "SHORT" : null,
    ema8: e8, atr: dAtr };
}
function replay(pair, candles, splitTimestamp, options = {}) {
  const trades = [];
  let position = null, armed = true;
  const firstValid = candles.findIndex((_, i) => dailyBars(candles.slice(0, i + 1)).length >= 25);
  for (let i = Math.max(firstValid, 0); i < candles.length - 1; i++) {
    const bar = candles[i], history = candles.slice(0, i + 1);
    const ctx = dailyContext(history);
    const closes = history.map(x => x.close), k = stochK(closes);
    const fourH5 = ema(closes, 5).at(-1), fourH13 = ema(closes, 13).at(-1);
    const fourHDirection = fourH5 > fourH13 ? "LONG" : fourH5 < fourH13 ? "SHORT" : null;
    const priorCloses = closes.slice(0, -1);
    const priorEma5 = ema(priorCloses, 5).at(-1), priorEma13 = ema(priorCloses, 13).at(-1);
    const fourHCrossDirection = priorEma5 <= priorEma13 && fourH5 > fourH13 ? "LONG"
      : priorEma5 >= priorEma13 && fourH5 < fourH13 ? "SHORT" : null;
    const fourHCrossSlopeDirection = fourHCrossDirection && ctx?.slopeDirection === fourHCrossDirection
      ? fourHCrossDirection : null;
    if (position) {
      const favourable = position.direction === "LONG" ? Math.max(0, bar.high - position.entry) : Math.max(0, position.entry - bar.low);
      const adverse = position.direction === "LONG" ? Math.max(0, position.entry - bar.low) : Math.max(0, bar.high - position.entry);
      position.mfePct = Math.max(position.mfePct, favourable / position.entry * 100);
      position.maePct = Math.max(position.maePct, adverse / position.entry * 100);
      const stopHit = position.direction === "LONG" ? bar.low <= position.stop : bar.high >= position.stop;
      const targetHit = position.direction === "LONG" ? bar.high >= position.target : bar.low <= position.target;
      const dailyFlip = options.management === "daily_flip" && ctx?.direction && ctx.direction !== position.direction;
      const fourHCrossFlip = options.management === "fourh_cross_reverse"
        && fourHCrossDirection && fourHCrossDirection !== position.direction;
      const oppositeExtreme = position.direction === "LONG" ? k > 80 : k < 20;
      const stochExit = options.management === "daily_guard" && oppositeExtreme && ctx?.direction !== position.direction;
      const ageMs = bar.timestamp - position.entryTimestamp;
      const unrealisedPct = pct(position.direction, position.entry, bar.close);
      const dailyReversalExit = options.management === "momentum" && !!ctx?.direction
        && ctx.direction !== position.direction && unrealisedPct <= 0;
      const momentumExit = options.management === "momentum" && ageMs >= 8 * 60 * 60 * 1000
        && unrealisedPct <= 0 && fourHDirection !== position.direction;
      const trendProtectedStochExit = options.management === "momentum" && oppositeExtreme
        && !(ctx?.direction === position.direction && fourHDirection === position.direction);
      let reason = null, exit = bar.close;
      if (stopHit) { reason = "stop"; exit = position.stop; }
      else if (targetHit) { reason = "target"; exit = position.target; }
      else if (dailyFlip) reason = "daily_ema_flip";
      else if (fourHCrossFlip) reason = "4h_ema5_13_cross_reversal";
      else if (dailyReversalExit) reason = "daily_ema8_21_reversed_unprofitable";
      else if (momentumExit) reason = "4h_ema5_13_misaligned_unprofitable_after_grace";
      else if (stochExit || trendProtectedStochExit) reason = "opposite_stoch_without_daily_and_4h_alignment";
      if (reason) {
        trades.push({ pair, direction: position.direction, entryTimestamp: position.entryTimestamp, entry: position.entry,
          exitTimestamp: bar.timestamp + INTERVAL_MS, exit, reason,
          grossPct: pct(position.direction, position.entry, exit), entryExtensionAtr: position.entryExtensionAtr,
          mfePct: position.mfePct, maePct: position.maePct, dailyDirectionAtEntry: position.dailyDirectionAtEntry,
          dailyAlignedAtExit: ctx?.direction === position.direction });
        position = null;
      }
    }
    if (position) continue;
    const direction = options.directionMode === "daily_fast" ? ctx?.fastDirection
      : options.directionMode === "fourh_fast" ? fourHDirection
      : options.directionMode === "fourh_cross" ? fourHCrossDirection
      : options.directionMode === "fourh_cross_slope" ? fourHCrossSlopeDirection : ctx?.direction;
    const extreme = options.directionMode === "fourh_cross" ? !!direction
      : direction === "LONG" ? k < 20 : direction === "SHORT" ? k > 80 : false;
    // Re-arm only after Stoch RSI has left the same extreme. This prevents
    // repeated alerts from a continuously oversold/overbought condition.
    if (!extreme) armed = true;
    if (!direction || !extreme || (options.rearm && !armed)) continue;
    const volatility = atr(history);
    if (!(volatility > 0)) continue;
    const dailyExtensionAtr = ctx?.atr > 0 ? Math.abs(bar.close - ctx.ema8) / ctx.atr : null;
    if (options.maxExtensionAtr != null && dailyExtensionAtr != null && dailyExtensionAtr > options.maxExtensionAtr) continue;
    const next = candles[i + 1], entry = next.open;
    const stop = direction === "LONG" ? entry - 2 * volatility : entry + 2 * volatility;
    const target = direction === "LONG" ? entry + TARGET_ATR_MULTIPLIER * volatility : entry - TARGET_ATR_MULTIPLIER * volatility;
    position = { direction, entry, entryTimestamp: next.timestamp, stop, target, entryExtensionAtr: dailyExtensionAtr,
      dailyDirectionAtEntry: ctx?.direction ?? null, mfePct: 0, maePct: 0 };
    if (options.rearm) armed = false;
  }
  if (position) {
    const last = candles.at(-1), exit = last.close;
    trades.push({ pair, direction: position.direction, entryTimestamp: position.entryTimestamp, entry: position.entry,
      exitTimestamp: last.timestamp, exit, reason: "end_of_sample_mark", grossPct: pct(position.direction, position.entry, exit),
      entryExtensionAtr: position.entryExtensionAtr, mfePct: position.mfePct, maePct: position.maePct,
      dailyDirectionAtEntry: position.dailyDirectionAtEntry, dailyAlignedAtExit: dailyContext(candles)?.direction === position.direction });
  }
  return { pair, bars: candles.length, from: new Date(candles[0].timestamp).toISOString(), to: new Date(candles.at(-1).timestamp).toISOString(), splitTimestamp, trades };
}
function extensionBreakdown(trades, bps) {
  const buckets = { under_1_atr: [], one_to_two_atr: [], over_2_atr: [], unknown: [] };
  for (const t of trades) {
    const x = t.entryExtensionAtr;
    (x == null ? buckets.unknown : x < 1 ? buckets.under_1_atr : x <= 2 ? buckets.one_to_two_atr : buckets.over_2_atr).push(t);
  }
  return Object.fromEntries(Object.entries(buckets).map(([k, v]) => [k, metrics(v, bps)]));
}

async function main() {
  const assetPairs = await getJson(`${API}/AssetPairs`), runs = [];
  for (const symbol of SYMBOLS) {
    const base = symbol === "BTC" ? "XBT" : symbol === "DOGE" ? "XDG" : symbol;
    const matches = Object.entries(assetPairs).filter(([, v]) => v.status === "online" && [`${base}/USD`, `${base}/USDT`].includes(v.wsname?.toUpperCase()));
    matches.sort((a, b) => (a[1].wsname.endsWith("/USD") ? -1 : 1) - (b[1].wsname.endsWith("/USD") ? -1 : 1));
    if (!matches.length) { console.log(`SKIP ${symbol}: no Kraken spot pair`); continue; }
    const [key, info] = matches[0]; await sleep(1100);
    const result = await getJson(`${API}/OHLC?pair=${encodeURIComponent(info.altname || key)}&interval=240`);
    const dataKey = Object.keys(result).find(k => k !== "last"), now = Date.now();
    const candles = (result[dataKey] || []).map(r => ({ timestamp: +r[0] * 1000, open: +r[1], high: +r[2], low: +r[3], close: +r[4], volume: +r[6] }))
      .filter(c => c.timestamp + INTERVAL_MS <= now).sort((a, b) => a.timestamp - b.timestamp);
    if (candles.length < 200) { console.log(`SKIP ${symbol}: only ${candles.length} closed bars`); continue; }
    const firstValid = candles.findIndex((_, i) => dailyBars(candles.slice(0, i + 1)).length >= 25);
    const splitTimestamp = candles[firstValid].timestamp + (candles.at(-1).timestamp - candles[firstValid].timestamp) * 0.7;
    runs.push({
      baseline: replay(symbol, candles, splitTimestamp),
      rearmed: replay(symbol, candles, splitTimestamp, { rearm: true }),
      noChase2ATR: replay(symbol, candles, splitTimestamp, { rearm: true, maxExtensionAtr: 2 }),
      dailyGuard: replay(symbol, candles, splitTimestamp, { rearm: true, management: "daily_guard" }),
      dailyFlip: replay(symbol, candles, splitTimestamp, { rearm: true, management: "daily_flip" }),
      dailyFast513: replay(symbol, candles, splitTimestamp, { directionMode: "daily_fast" }),
      fourHFast513: replay(symbol, candles, splitTimestamp, { directionMode: "fourh_fast" }),
      fourHCrossEntry: replay(symbol, candles, splitTimestamp, { directionMode: "fourh_cross" }),
      fourHCrossReversal: replay(symbol, candles, splitTimestamp, { directionMode: "fourh_cross", management: "fourh_cross_reverse" }),
      fourHCrossSlopeEntry: replay(symbol, candles, splitTimestamp, { directionMode: "fourh_cross_slope" }),
      fourHCrossSlopeReversal: replay(symbol, candles, splitTimestamp, { directionMode: "fourh_cross_slope", management: "fourh_cross_reverse" }),
      momentumManaged: replay(symbol, candles, splitTimestamp, { management: "momentum" })
    });
    console.log(`FETCHED ${symbol}: ${candles.length} closed 4H bars`);
  }
  if (runs.length < 5) throw new Error(`Only ${runs.length} pairs; need at least five`);
  const variants = ["baseline","rearmed","noChase2ATR","dailyFast513","fourHFast513","fourHCrossEntry","fourHCrossReversal","fourHCrossSlopeEntry","fourHCrossSlopeReversal","momentumManaged","dailyGuard","dailyFlip"];
  const variantRuns = Object.fromEntries(variants.map(v => [v, runs.map(r => r[v])]));
  const all = variantRuns.baseline.flatMap(r => r.trades).sort((a, b) => a.entryTimestamp - b.entryTimestamp);
  const oos = variantRuns.baseline.flatMap(r => r.trades.filter(t => t.entryTimestamp >= r.splitTimestamp));
  const report = {
    generatedAt: new Date().toISOString(),
    source: "Kraken public Spot OHLC, 4H, up to 720 closed candles per pair",
    strategy: {
      entry: "Baseline uses completed daily EMA8/21; comparison variants use completed daily EMA5/13 or closed 4H EMA5/13. All use closed 4H Stoch RSI extreme and next 4H open fills.",
      exit: "Fixed 2x ATR(14) stop and 4x ATR(14) target, measured from actual next-bar entry; stop-first if both levels touched in one candle",
      deliberatelyRemoved: ["trendline and pivot requirements","Stoch K/D turning or cross","4H EMA5/13 entry or management","daily reversal exit","opposite-Stoch exit","hysteresis","exhaustion lock","minimum R:R gate","partial take-profit","trade TTL","regime-based sizing"]
    },
    coverage: runs.map(r => ({ pair: r.baseline.pair, bars: r.baseline.bars, from: r.baseline.from, to: r.baseline.to,
      baselineTrades: r.baseline.trades.length, rearmedTrades: r.rearmed.trades.length })),
    methodology: {
      warmup: "Signals begin after at least 25 completed UTC daily bars",
      fill: "Next 4H candle open after signal candle closes",
      costs: "0, 10, 20 and 40 round-trip basis points deducted per completed trade",
      outOfSample: "Last 30% of each pair's post-warmup period; rules fixed, no parameter optimisation",
      concurrency: "At most one open position per pair; no portfolio-wide position cap or sizing",
      directionalSpeed: "dailyFast513 uses completed daily EMA5/13 instead of EMA8/21; fourHFast513 uses closed 4H EMA5/13 direction with Stoch extremes; fourHCrossEntry triggers directly on the closed 4H EMA5/13 crossover without waiting for a Stoch extreme; fourHCrossReversal also closes and reverses an existing position on an opposite closed 4H crossover. Slope variants require daily EMA8 to be rising for a long crossover or falling for a short crossover, even before daily EMA8/21 flips. Signals fill next 4H open.",
      momentumManagement: "momentumManaged retains baseline entries and 2x ATR stop / 4x ATR target. After 8h, exits an unprofitable position if closed 4H EMA5/13 opposes; opposite Stoch exits are suppressed only while daily EMA8/21 and 4H EMA5/13 both align.",
      duplicateSuppression: "After an entry, same-direction setup remains disarmed until Stoch RSI K exits its extreme; a new entry requires a fresh extreme.",
      overextension: "Distance from daily EMA8 divided by daily ATR(14); noChase2ATR skips entries above 2 daily ATR.",
      dailyManagement: "dailyGuard preserves stop/target and only permits an opposite Stoch extreme exit when daily EMA8/21 no longer agrees; dailyFlip preserves the stop but exits at close on completed daily EMA direction reversal.",
      excursions: "Each trade records maximum favourable and adverse excursion (MFE/MAE) in percentage terms.",
      limitations: "These are isolated per-pair replay variants, not a portfolio simulation. Same-day daily bars use the six-4H-bar completeness rule; OHLC-only execution cannot resolve intrabar ordering beyond stop-first."
    },
    results: COST_BPS.map(bps => ({
      roundTripCostBps: bps,
      variants: Object.fromEntries(variants.map(v => {
        const ts = variantRuns[v].flatMap(r => r.trades).sort((a,b)=>a.entryTimestamp-b.entryTimestamp);
        const os = variantRuns[v].flatMap(r => r.trades.filter(t=>t.entryTimestamp>=r.splitTimestamp));
        return [v, { fullPeriod: metrics(ts,bps), outOfSample: metrics(os,bps),
          outOfSampleLong: metrics(os.filter(t=>t.direction==="LONG"),bps),
          outOfSampleShort: metrics(os.filter(t=>t.direction==="SHORT"),bps),
          extensionBucketsOOS: extensionBreakdown(os,bps),
          dailyAlignedAtExitOOS: metrics(os.filter(t=>t.dailyAlignedAtExit),bps),
          dailyMisalignedAtExitOOS: metrics(os.filter(t=>!t.dailyAlignedAtExit),bps) }];
      }))
    })),
    trades: Object.fromEntries(variants.map(v=>[v,variantRuns[v].flatMap(r=>r.trades)]))
  };
  fs.mkdirSync("artifacts", { recursive: true });
  fs.writeFileSync("artifacts/minimal-ema-stoch-replay.json", JSON.stringify(report, null, 2));
  console.log("MINIMAL_EMA_STOCH_REPLAY_JSON_START");
  console.log(JSON.stringify(report, null, 2));
  console.log("MINIMAL_EMA_STOCH_REPLAY_JSON_END");
}
main().catch(e => { console.error(e); process.exitCode = 1; });
