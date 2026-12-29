#!/usr/bin/env node
/**
 * Production V29 historical replay.
 *
 * Entry: completed UTC daily EMA8/21 direction + closed 4H Stoch RSI K
 * directional extreme + current closed-candle %K slope + (daily pivot
 * rejection OR MACD exhaustion) in the last three closed 4H candles.
 * Fill: next 4H candle open.
 * Exit: fixed 2x ATR(14) stop / 5x ATR(14) single full target.
 *
 * Read-only public Kraken Spot OHLC. No credentials or trading actions.
 * This is an isolated per-pair OHLC replay, not an exchange execution simulator.
 */
import fs from "node:fs";
import { pathToFileURL } from "node:url";

const API = "https://api.kraken.com/0/public";
const INTERVAL_MS = 4 * 60 * 60 * 1000;
const SYMBOLS = ["BTC", "ETH", "SOL", "HYPE", "DOGE", "LINK", "ZEC", "VIRTUAL", "NEAR", "SUI"];
const COST_BPS = [0, 10, 20, 40];
const STOP_ATR_MULTIPLIER = 2;
const TARGET_ATR_MULTIPLIER = 5;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const mean = xs => xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0;

async function getJson(url) {
  let error;
  for (let i = 0; i < 4; i++) {
    try {
      const response = await fetch(url, { headers: { "User-Agent": "CXSwitch-V29-Replay/1.0" }, signal: AbortSignal.timeout(20000) });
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
  return [...groups.values()].filter(bars => bars.length === 6).map(bars => ({
    timestamp: bars[0].timestamp, open: bars[0].open,
    high: Math.max(...bars.map(x => x.high)), low: Math.min(...bars.map(x => x.low)),
    close: bars.at(-1).close, volume: bars.reduce((s, x) => s + x.volume, 0)
  })).sort((a, b) => a.timestamp - b.timestamp);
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
  return smoothed.length >= 3 ? Math.round(smoothed.at(-1) * 10) / 10 : 50;
}

function atr(candles, period = 14) {
  const tr = [];
  for (let i = Math.max(1, candles.length - period); i < candles.length; i++) {
    const c = candles[i], p = candles[i - 1];
    tr.push(Math.max(c.high - c.low, Math.abs(c.high - p.close), Math.abs(c.low - p.close)));
  }
  return mean(tr);
}

function calculateMacdHistogram(closes) {
  if (closes.length < 35 || closes.some(value => !Number.isFinite(value))) return null;
  const fast = ema(closes, 12), slow = ema(closes, 26);
  const macdLine = fast.map((value, index) => value - slow[index]);
  const signalLine = ema(macdLine, 9);
  const histogram = macdLine.map((value, index) => value - signalLine[index]);
  if (histogram.length < 2) return null;
  const current = histogram.at(-1), previous = histogram.at(-2);
  return Number.isFinite(current) && Number.isFinite(previous) ? { current, previous } : null;
}

function hasShortMacdExhaustion(current, previous) {
  return (previous > 0 && current > 0 && current < previous) || (previous >= 0 && current < 0);
}
function hasLongMacdExhaustion(current, previous) {
  return (previous < 0 && current < 0 && current > previous) || (previous <= 0 && current > 0);
}

function dailyPivotLevels(candle) {
  if (!candle) return null;
  const range = candle.high - candle.low, p = (candle.high + candle.low + candle.close) / 3;
  return { P: p, R1: 2 * p - candle.low, R2: p + range, S1: 2 * p - candle.high, S2: p - range };
}

function pivotRejection(candle, pivots, direction) {
  const range = candle.high - candle.low;
  if (!pivots || range <= 0) return null;
  if (direction === "SHORT") {
    const upperWick = candle.high - Math.max(candle.open, candle.close);
    const rejection = candle.close < candle.open || upperWick / range >= 0.35;
    if (!rejection) return null;
    for (const level of [pivots.P, pivots.R1, pivots.R2]) {
      if (Math.abs(candle.high - level) / level <= 0.0025 && candle.close < level) return level;
    }
  } else {
    const lowerWick = Math.min(candle.open, candle.close) - candle.low;
    const rejection = candle.close > candle.open || lowerWick / range >= 0.35;
    if (!rejection) return null;
    for (const level of [pivots.P, pivots.S1, pivots.S2]) {
      if (Math.abs(candle.low - level) / level <= 0.0025 && candle.close > level) return level;
    }
  }
  return null;
}

function structuralEvidence(candles, daily, direction) {
  const pivots = dailyPivotLevels(daily.at(-1));
  const start = Math.max(0, candles.length - 3);
  let pivot = false;
  for (let i = candles.length - 1; i >= start; i--) {
    const level = pivotRejection(candles[i], pivots, direction);
    if (level === null) continue;
    const invalidated = candles.slice(i + 1).some(later => direction === "SHORT" ? later.close > level : later.close < level);
    if (!invalidated) { pivot = true; break; }
  }
  let macd = false;
  for (let i = start; i < candles.length; i++) {
    const histogram = calculateMacdHistogram(candles.slice(0, i + 1).map(x => x.close));
    if (!histogram) continue;
    if (direction === "SHORT" ? hasShortMacdExhaustion(histogram.current, histogram.previous) : hasLongMacdExhaustion(histogram.current, histogram.previous)) macd = true;
  }
  return { pivot, macd, ready: pivot || macd };
}

export function v29EntryChecks({ direction, currentK, previousK, pivotRejection: pivot, macdExhaustion: macd }) {
  const extreme = direction === "LONG" ? currentK < 20 : direction === "SHORT" ? currentK > 80 : false;
  const slopeAligned = direction === "LONG" ? currentK > previousK : direction === "SHORT" ? currentK < previousK : false;
  const structuralReady = !!pivot || !!macd;
  return { extreme, slopeAligned, structuralReady, ready: !!direction && extreme && slopeAligned && structuralReady };
}

export function v29RiskLevels(direction, entry, volatility) {
  return {
    stop: direction === "LONG" ? entry - STOP_ATR_MULTIPLIER * volatility : entry + STOP_ATR_MULTIPLIER * volatility,
    target: direction === "LONG" ? entry + TARGET_ATR_MULTIPLIER * volatility : entry - TARGET_ATR_MULTIPLIER * volatility
  };
}

function dailyContext(candles) {
  const daily = dailyBars(candles);
  if (daily.length < 25) return null;
  const closes = daily.map(x => x.close), e8 = ema(closes, 8).at(-1), e21 = ema(closes, 21).at(-1);
  return { direction: e8 > e21 ? "LONG" : e8 < e21 ? "SHORT" : null, ema8: e8, atr: atr(daily) };
}

export function evaluateV29Entry(candles) {
  const daily = dailyBars(candles);
  if (daily.length < 25 || candles.length < 35) return { direction: null, ready: false, reason: "warmup" };
  const dailyCloses = daily.map(x => x.close), e8 = ema(dailyCloses, 8).at(-1), e21 = ema(dailyCloses, 21).at(-1);
  const direction = e8 > e21 ? "LONG" : e8 < e21 ? "SHORT" : null;
  const closes = candles.map(x => x.close);
  const currentK = stochK(closes), previousK = stochK(closes.slice(0, -1));
  const structure = direction ? structuralEvidence(candles, daily, direction) : { pivot: false, macd: false, ready: false };
  const checks = v29EntryChecks({ direction, currentK, previousK, pivotRejection: structure.pivot, macdExhaustion: structure.macd });
  return { direction, currentK, previousK, ...checks, ...structure };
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
    maxCumulativeTradeReturnDrawdownPct: +maxDrawdown.toFixed(2),
    sumOfTradeReturnsPct: +rs.reduce((s, x) => s + x, 0).toFixed(2)
  };
}

function replay(pair, candles, splitTimestamp) {
  const trades = [];
  let position = null;
  const firstValid = candles.findIndex((_, i) => dailyBars(candles.slice(0, i + 1)).length >= 25);
  for (let i = Math.max(firstValid, 0); i < candles.length - 1; i++) {
    const bar = candles[i], history = candles.slice(0, i + 1);
    let exitedThisBar = false;
    if (position) {
      const favourable = position.direction === "LONG" ? Math.max(0, bar.high - position.entry) : Math.max(0, position.entry - bar.low);
      const adverse = position.direction === "LONG" ? Math.max(0, position.entry - bar.low) : Math.max(0, bar.high - position.entry);
      position.mfePct = Math.max(position.mfePct, favourable / position.entry * 100);
      position.maePct = Math.max(position.maePct, adverse / position.entry * 100);
      const stopHit = position.direction === "LONG" ? bar.low <= position.stop : bar.high >= position.stop;
      const targetHit = position.direction === "LONG" ? bar.high >= position.target : bar.low <= position.target;
      let reason = null, exit = bar.close;
      if (stopHit) { reason = "fixed_stop"; exit = position.stop; }
      else if (targetHit) { reason = "single_target"; exit = position.target; }
      if (reason) {
        trades.push({ pair, direction: position.direction, entryTimestamp: position.entryTimestamp, entry: position.entry,
          exitTimestamp: bar.timestamp + INTERVAL_MS, exit, reason, grossPct: pct(position.direction, position.entry, exit),
          mfePct: position.mfePct, maePct: position.maePct, dailyDirectionAtEntry: position.dailyDirectionAtEntry,
          dailyAlignedAtExit: dailyContext(history)?.direction === position.direction });
        position = null;
        exitedThisBar = true;
      }
    }
    if (position || exitedThisBar) continue;
    const entry = evaluateV29Entry(history);
    if (!entry.ready) continue;
    const volatility = atr(history);
    if (!(volatility > 0)) continue;
    const next = candles[i + 1], fillPrice = next.open;
    const levels = v29RiskLevels(entry.direction, fillPrice, volatility);
    position = { direction: entry.direction, entry: fillPrice, entryTimestamp: next.timestamp,
      stop: levels.stop, target: levels.target, dailyDirectionAtEntry: entry.direction, mfePct: 0, maePct: 0 };
  }
  if (position) {
    const last = candles.at(-1), exit = last.close;
    trades.push({ pair, direction: position.direction, entryTimestamp: position.entryTimestamp, entry: position.entry,
      exitTimestamp: last.timestamp, exit, reason: "end_of_sample_mark", grossPct: pct(position.direction, position.entry, exit),
      mfePct: position.mfePct, maePct: position.maePct, dailyDirectionAtEntry: position.dailyDirectionAtEntry,
      dailyAlignedAtExit: dailyContext(candles)?.direction === position.direction });
  }
  return { pair, bars: candles.length, from: new Date(candles[0].timestamp).toISOString(), to: new Date(candles.at(-1).timestamp).toISOString(), splitTimestamp, trades };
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
    const baseline = replay(symbol, candles, splitTimestamp);
    runs.push({ baseline });
    console.log(`FETCHED ${symbol}: ${candles.length} closed 4H bars · V29 trades ${baseline.trades.length}`);
  }
  if (runs.length < 5) throw new Error(`Only ${runs.length} pairs; need at least five`);
  const all = runs.flatMap(r => r.baseline.trades).sort((a, b) => a.entryTimestamp - b.entryTimestamp);
  const oos = runs.flatMap(r => r.baseline.trades.filter(t => t.entryTimestamp >= r.baseline.splitTimestamp)).sort((a, b) => a.entryTimestamp - b.entryTimestamp);
  const report = {
    generatedAt: new Date().toISOString(),
    source: "Kraken public Spot OHLC, closed 4H bars; up to 720 candles per pair",
    strategy: {
      entry: "Production V29: completed UTC daily EMA8/21 direction + closed 4H Stoch RSI K extreme (LONG <20 / SHORT >80) + directional closed-candle %K slope + (previous completed daily pivot rejection OR MACD(12,26,9) histogram exhaustion) within the last three closed 4H bars.",
      exit: "Production V29 fixed 2x ATR(14) stop / 5x ATR(14) single full target. If both are touched within one OHLC candle, stop-first.",
      fill: "Signal evaluated on a closed 4H candle; entry at the next 4H candle open; stop and target recomputed from that fill and the signal candle's ATR(14).",
      nonGatingContext: "Trendline, BTC/macro context, progressive intelligence, ENTRY_2 and ADD do not gate the V29 ENTRY_1 replay."
    },
    coverage: runs.map(r => ({ pair: r.baseline.pair, bars: r.baseline.bars, from: r.baseline.from, to: r.baseline.to, trades: r.baseline.trades.length })),
    perPairOutOfSample: runs.map(r => {
      const pairTrades = r.baseline.trades.filter(t => t.entryTimestamp >= r.baseline.splitTimestamp).sort((a, b) => a.entryTimestamp - b.entryTimestamp);
      return { pair: r.baseline.pair, sampleTrades: pairTrades.length, results: COST_BPS.map(bps => ({ roundTripCostBps: bps, metrics: metrics(pairTrades, bps) })) };
    }),
    methodology: {
      warmup: "At least 25 completed UTC daily bars; Stoch RSI and MACD must also have sufficient history.",
      fill: "Next 4H candle open after the signal candle closes.",
      costs: "0, 10, 20 and 40 round-trip basis points deducted per completed trade.",
      outOfSample: "Last 30% of each pair's post-warmup period; fixed V29 rules, no parameter optimisation.",
      aggregation: "Combined trade metrics use chronological order. Expectancy and profit factor are per-trade percentage statistics. Sum-of-trade-return and cumulative-return drawdown figures are unweighted, non-compounded diagnostics, not portfolio returns or portfolio drawdown.",
      concurrency: "At most one open position per pair; isolated per-pair results, not a portfolio-level capital allocation simulation.",
      execution: "OHLC-only. Stop is prioritised if stop and target are both touched in the same 4H candle. Does not simulate alert-dispatch latency, spread, partial fills or exchange execution.",
      limitations: "Kraken spot history is used for the 10 supported markets in this replay. LIGHTER is not included if Kraken has no matching spot market. Results are historical research, not a forecast or guarantee."
    },
    results: COST_BPS.map(bps => ({
      roundTripCostBps: bps,
      fullPeriod: metrics(all, bps),
      outOfSample: metrics(oos, bps),
      outOfSampleLong: metrics(oos.filter(t => t.direction === "LONG"), bps),
      outOfSampleShort: metrics(oos.filter(t => t.direction === "SHORT"), bps),
      dailyAlignedAtExitOOS: metrics(oos.filter(t => t.dailyAlignedAtExit), bps),
      dailyMisalignedAtExitOOS: metrics(oos.filter(t => !t.dailyAlignedAtExit), bps)
    })),
    trades: all
  };
  fs.mkdirSync("artifacts", { recursive: true });
  fs.writeFileSync("artifacts/minimal-ema-stoch-replay.json", JSON.stringify(report, null, 2));
  console.log("PRODUCTION_V29_REPLAY_JSON_START");
  console.log(JSON.stringify(report, null, 2));
  console.log("PRODUCTION_V29_REPLAY_JSON_END");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(e => { console.error(e); process.exitCode = 1; });
}

export { dailyBars, stochK, atr, structuralEvidence, replay, metrics };
