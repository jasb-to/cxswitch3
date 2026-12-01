#!/usr/bin/env node
/**
 * Minimal EMA + Stoch RSI Kraken replay.
 *
 * Entry: daily EMA8/21 direction + closed 4H Stoch RSI K extreme.
 * Exit: fixed 2x ATR stop / 5x ATR target only.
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
function replay(pair, candles, splitTimestamp) {
  const trades = [];
  let position = null;
  const firstValid = candles.findIndex((_, i) => dailyBars(candles.slice(0, i + 1)).length >= 25);
  for (let i = Math.max(firstValid, 0); i < candles.length - 1; i++) {
    const bar = candles[i], history = candles.slice(0, i + 1);
    if (position) {
      const stopHit = position.direction === "LONG" ? bar.low <= position.stop : bar.high >= position.stop;
      const targetHit = position.direction === "LONG" ? bar.high >= position.target : bar.low <= position.target;
      let reason = null, exit = bar.close;
      if (stopHit) { reason = "stop"; exit = position.stop; }
      else if (targetHit) { reason = "target"; exit = position.target; }
      if (reason) {
        trades.push({ pair, direction: position.direction, entryTimestamp: position.entryTimestamp, entry: position.entry, exitTimestamp: bar.timestamp + INTERVAL_MS, exit, reason, grossPct: pct(position.direction, position.entry, exit) });
        position = null;
      }
    }
    if (position) continue;
    const direction = dailyDirection(history), closes = history.map(x => x.close), k = stochK(closes);
    const extreme = direction === "LONG" ? k < 20 : direction === "SHORT" ? k > 80 : false;
    if (!direction || !extreme) continue;
    const volatility = atr(history);
    if (!(volatility > 0)) continue;
    const next = candles[i + 1], entry = next.open;
    const stop = direction === "LONG" ? entry - 2 * volatility : entry + 2 * volatility;
    const target = direction === "LONG" ? entry + 5 * volatility : entry - 5 * volatility;
    position = { direction, entry, entryTimestamp: next.timestamp, stop, target };
  }
  if (position) {
    const last = candles.at(-1), exit = last.close;
    trades.push({ pair, direction: position.direction, entryTimestamp: position.entryTimestamp, entry: position.entry, exitTimestamp: last.timestamp, exit, reason: "end_of_sample_mark", grossPct: pct(position.direction, position.entry, exit) });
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
    runs.push(replay(symbol, candles, splitTimestamp));
    console.log(`FETCHED ${symbol}: ${candles.length} closed 4H bars`);
  }
  if (runs.length < 5) throw new Error(`Only ${runs.length} pairs; need at least five`);
  const all = runs.flatMap(r => r.trades).sort((a, b) => a.entryTimestamp - b.entryTimestamp);
  const oos = runs.flatMap(r => r.trades.filter(t => t.entryTimestamp >= r.splitTimestamp));
  const report = {
    generatedAt: new Date().toISOString(),
    source: "Kraken public Spot OHLC, 4H, up to 720 closed candles per pair",
    strategy: {
      entry: "Daily EMA8/21 direction; closed 4H Stoch RSI K<20 for LONG or K>80 for SHORT; fill at next 4H open",
      exit: "Fixed 2x ATR(14) stop and 5x ATR(14) target, measured from actual next-bar entry; stop-first if both levels touched in one candle",
      deliberatelyRemoved: ["trendline and pivot requirements","Stoch K/D turning or cross","4H EMA5/13 entry or management","daily reversal exit","opposite-Stoch exit","hysteresis","exhaustion lock","minimum R:R gate","partial take-profit","trade TTL","regime-based sizing"]
    },
    methodology: {
      warmup: "Signals begin after at least 25 completed UTC daily bars",
      fill: "Next 4H candle open after signal candle closes",
      costs: "0, 10, 20 and 40 round-trip basis points deducted per completed trade",
      outOfSample: "Last 30% of each pair's post-warmup period; rules fixed, no parameter optimisation",
      concurrency: "At most one open position per pair; no portfolio-wide position cap or sizing",
      limitations: "Public spot OHLC only; excludes spread/order-book impact, funding, leverage, partial fills and portfolio-level exposure. Final open trade is marked to final close."
    },
    coverage: runs.map(r => ({ pair: r.pair, bars: r.bars, from: r.from, to: r.to, trades: r.trades.length })),
    results: COST_BPS.map(bps => ({
      roundTripCostBps: bps,
      fullPeriod: metrics(all, bps),
      outOfSampleLast30Pct: metrics(oos, bps),
      outOfSampleLong: metrics(oos.filter(t => t.direction === "LONG"), bps),
      outOfSampleShort: metrics(oos.filter(t => t.direction === "SHORT"), bps),
      perPairOOS: runs.map(r => ({ pair: r.pair, ...metrics(r.trades.filter(t => t.entryTimestamp >= r.splitTimestamp), bps) }))
    })),
    trades: all
  };
  fs.mkdirSync("artifacts", { recursive: true });
  fs.writeFileSync("artifacts/minimal-ema-stoch-replay.json", JSON.stringify(report, null, 2));
  console.log("MINIMAL_EMA_STOCH_REPLAY_JSON_START");
  console.log(JSON.stringify(report, null, 2));
  console.log("MINIMAL_EMA_STOCH_REPLAY_JSON_END");
}
main().catch(e => { console.error(e); process.exitCode = 1; });
