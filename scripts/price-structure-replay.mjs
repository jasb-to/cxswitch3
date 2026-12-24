#!/usr/bin/env node
/**
 * V29 vs price-structure research replay.
 *
 * Read-only Kraken public Spot OHLC. No credentials and no trading actions.
 * All variants use identical next-4H-open fills, 2x ATR stops, 5x ATR targets,
 * stop-first intrabar handling, per-pair single-position limits and OOS splits.
 *
 * Variants:
 *   v29_baseline      completed UTC daily EMA8/21 + closed 4H Stoch RSI extreme
 *   horizontal_20     close-break of prior 20-bar high/low (0.10 ATR buffer)
 *   horizontal_20_8slope  same horizontal break, confirmed daily EMA8 slope
 *                       must point in the breakout direction (EMA8/21 cross
 *                       deliberately NOT required)
 *   diagonal_pivots   close-break of regression through the last five confirmed
 *                     opposite-side 4H swing pivots (0.10 ATR buffer)
 *
 * The diagonal variant is a price-structure comparator, not the app's present
 * display-only diagonal support/resistance diagnostic.
 */
import fs from "node:fs";

const API = "https://api.kraken.com/0/public";
const INTERVAL_MS = 4 * 60 * 60 * 1000;
const SYMBOLS = ["BTC", "ETH", "SOL", "HYPE", "DOGE", "LINK", "ZEC", "VIRTUAL", "NEAR", "SUI"];
const COST_BPS = [0, 10, 20, 40];
const STOP_ATR = 2;
const TARGET_ATR = 5;
const HORIZONTAL_LOOKBACK = 20;
const BREAK_BUFFER_ATR = 0.10;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const mean = xs => xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0;

async function getJson(url) {
  let error;
  for (let i = 0; i < 4; i++) {
    try {
      const response = await fetch(url, {
        headers: { "User-Agent": "CXSwitch-Price-Structure-Replay/1.0" },
        signal: AbortSignal.timeout(20000)
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const json = await response.json();
      if (json.error?.length) throw new Error(json.error.join(", "));
      return json.result;
    } catch (e) {
      error = e;
      if (i < 3) await sleep(1500 * (i + 1));
    }
  }
  throw error;
}
function ema(xs, period) {
  if (!xs.length) return [];
  const alpha = 2 / (period + 1), out = [xs[0]];
  for (let i = 1; i < xs.length; i++) out.push(xs[i] * alpha + out[i - 1] * (1 - alpha));
  return out;
}
function dailyBars(candles) {
  const groups = new Map();
  for (const c of candles) {
    const d = new Date(c.timestamp);
    const key = `${d.getUTCFullYear()}-${d.getUTCMonth()}-${d.getUTCDate()}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(c);
  }
  return [...groups.values()]
    .filter(bars => bars.length === 6)
    .map(bars => ({
      timestamp: bars[0].timestamp, open: bars[0].open,
      high: Math.max(...bars.map(x => x.high)),
      low: Math.min(...bars.map(x => x.low)),
      close: bars.at(-1).close,
      volume: bars.reduce((sum, x) => sum + x.volume, 0)
    }))
    .sort((a, b) => a.timestamp - b.timestamp);
}
function atr(candles, period = 14) {
  const tr = [];
  for (let i = Math.max(1, candles.length - period); i < candles.length; i++) {
    const c = candles[i], p = candles[i - 1];
    tr.push(Math.max(c.high - c.low, Math.abs(c.high - p.close), Math.abs(c.low - p.close)));
  }
  return mean(tr);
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
    const window = rsi.slice(i - 13, i + 1), low = Math.min(...window), high = Math.max(...window);
    raw.push(high === low ? 50 : (rsi[i] - low) / (high - low) * 100);
  }
  const smooth = [];
  for (let i = 2; i < raw.length; i++) smooth.push(mean(raw.slice(i - 2, i + 1)));
  return smooth.length ? Math.round(smooth.at(-1) * 10) / 10 : 50;
}
function dailyContext(candles) {
  const daily = dailyBars(candles);
  if (daily.length < 25) return null;
  const closes = daily.map(x => x.close);
  const e8 = ema(closes, 8), e21 = ema(closes, 21);
  const current8 = e8.at(-1), previous8 = e8.at(-2), current21 = e21.at(-1);
  return {
    direction: current8 > current21 ? "LONG" : current8 < current21 ? "SHORT" : null,
    ema8SlopeDirection: current8 > previous8 ? "LONG" : current8 < previous8 ? "SHORT" : null,
    ema8: current8, ema21: current21
  };
}
const pct = (direction, entry, exit) =>
  (direction === "LONG" ? exit - entry : entry - exit) / entry * 100;

function confirmedPivots(candles, maxCenterIndex, kind) {
  const pivots = [];
  // A centre is not usable until both right-hand 4H candles have closed.
  for (let j = 2; j <= maxCenterIndex && j + 2 < candles.length; j++) {
    const x = candles[j];
    const isHigh = x.high > candles[j - 1].high && x.high > candles[j - 2].high
      && x.high > candles[j + 1].high && x.high > candles[j + 2].high;
    const isLow = x.low < candles[j - 1].low && x.low < candles[j - 2].low
      && x.low < candles[j + 1].low && x.low < candles[j + 2].low;
    if ((kind === "high" && isHigh) || (kind === "low" && isLow)) {
      pivots.push({ index: j, price: kind === "high" ? x.high : x.low });
    }
  }
  return pivots.slice(-5);
}
function regressionAt(pivots, x) {
  if (pivots.length < 3) return null;
  const n = pivots.length;
  const sx = pivots.reduce((s, p) => s + p.index, 0);
  const sy = pivots.reduce((s, p) => s + p.price, 0);
  const sxy = pivots.reduce((s, p) => s + p.index * p.price, 0);
  const sx2 = pivots.reduce((s, p) => s + p.index * p.index, 0);
  const den = n * sx2 - sx * sx;
  if (!Number.isFinite(den) || den === 0) return null;
  const slope = (n * sxy - sx * sy) / den;
  const intercept = (sy - slope * sx) / n;
  const value = slope * x + intercept;
  return Number.isFinite(value) && value > 0 ? value : null;
}
function horizontalBreak(candles, i, direction) {
  if (i < HORIZONTAL_LOOKBACK + 1) return false;
  const prior = candles.slice(i - HORIZONTAL_LOOKBACK, i);
  const earlier = candles.slice(i - HORIZONTAL_LOOKBACK - 1, i - 1);
  const currentAtr = atr(candles.slice(0, i + 1));
  const priorAtr = atr(candles.slice(0, i));
  if (!(currentAtr > 0 && priorAtr > 0)) return false;
  const buffer = currentAtr * BREAK_BUFFER_ATR;
  const priorBuffer = priorAtr * BREAK_BUFFER_ATR;
  const previousClose = candles[i - 1].close, close = candles[i].close;
  if (direction === "LONG") {
    const level = Math.max(...prior.map(x => x.high));
    const previousLevel = Math.max(...earlier.map(x => x.high));
    return close > level + buffer && previousClose <= previousLevel + priorBuffer;
  }
  const level = Math.min(...prior.map(x => x.low));
  const previousLevel = Math.min(...earlier.map(x => x.low));
  return close < level - buffer && previousClose >= previousLevel - priorBuffer;
}
function diagonalBreak(candles, i, direction) {
  // Only pivots confirmed by bar i-1 are used for both sides of the cross test.
  const kind = direction === "LONG" ? "high" : "low";
  const pivots = confirmedPivots(candles.slice(0, i), i - 3, kind);
  const nowLine = regressionAt(pivots, i);
  const previousLine = regressionAt(pivots, i - 1);
  if (nowLine == null || previousLine == null) return false;
  const currentAtr = atr(candles.slice(0, i + 1));
  const priorAtr = atr(candles.slice(0, i));
  if (!(currentAtr > 0 && priorAtr > 0)) return false;
  const close = candles[i].close, previousClose = candles[i - 1].close;
  if (direction === "LONG") {
    return close > nowLine + currentAtr * BREAK_BUFFER_ATR
      && previousClose <= previousLine + priorAtr * BREAK_BUFFER_ATR;
  }
  return close < nowLine - currentAtr * BREAK_BUFFER_ATR
    && previousClose >= previousLine - priorAtr * BREAK_BUFFER_ATR;
}
function entryDirection(variant, history, ctx) {
  const i = history.length - 1;
  if (variant === "v29_baseline") {
    if (!ctx?.direction) return null;
    const k = stochK(history.map(x => x.close));
    return ctx.direction === "LONG" && k < 20 ? "LONG"
      : ctx.direction === "SHORT" && k > 80 ? "SHORT" : null;
  }
  const horizontalLong = horizontalBreak(history, i, "LONG");
  const horizontalShort = horizontalBreak(history, i, "SHORT");
  if (variant === "horizontal_20") {
    return horizontalLong ? "LONG" : horizontalShort ? "SHORT" : null;
  }
  if (variant === "horizontal_20_8slope") {
    if (horizontalLong && ctx?.ema8SlopeDirection === "LONG") return "LONG";
    if (horizontalShort && ctx?.ema8SlopeDirection === "SHORT") return "SHORT";
    return null;
  }
  const diagonalLong = diagonalBreak(history, i, "LONG");
  const diagonalShort = diagonalBreak(history, i, "SHORT");
  return diagonalLong ? "LONG" : diagonalShort ? "SHORT" : null;
}

function replay(pair, candles, splitTimestamp, variant) {
  const trades = [];
  let position = null;
  const firstValid = candles.findIndex((_, i) => dailyBars(candles.slice(0, i + 1)).length >= 25);
  for (let i = Math.max(firstValid, HORIZONTAL_LOOKBACK + 1); i < candles.length - 1; i++) {
    const bar = candles[i];
    const history = candles.slice(0, i + 1);
    const ctx = dailyContext(history);
    if (position) {
      const favourable = position.direction === "LONG"
        ? Math.max(0, bar.high - position.entry) : Math.max(0, position.entry - bar.low);
      const adverse = position.direction === "LONG"
        ? Math.max(0, position.entry - bar.low) : Math.max(0, bar.high - position.entry);
      position.mfePct = Math.max(position.mfePct, favourable / position.entry * 100);
      position.maePct = Math.max(position.maePct, adverse / position.entry * 100);
      const stopHit = position.direction === "LONG" ? bar.low <= position.stop : bar.high >= position.stop;
      const targetHit = position.direction === "LONG" ? bar.high >= position.target : bar.low <= position.target;
      let reason = null, exit = bar.close;
      if (stopHit) { reason = "stop"; exit = position.stop; }
      else if (targetHit) { reason = "target"; exit = position.target; }
      if (reason) {
        trades.push({
          pair, variant, direction: position.direction,
          entryTimestamp: position.entryTimestamp, entry: position.entry,
          exitTimestamp: bar.timestamp + INTERVAL_MS, exit, reason,
          grossPct: pct(position.direction, position.entry, exit),
          dailyDirectionAtEntry: position.dailyDirectionAtEntry,
          dailySlopeDirectionAtEntry: position.dailySlopeDirectionAtEntry,
          preDailyEmaFlip: position.dailyDirectionAtEntry !== position.direction,
          mfePct: position.mfePct, maePct: position.maePct
        });
        position = null;
      }
    }
    if (position) continue;
    const direction = entryDirection(variant, history, ctx);
    if (!direction) continue;
    const volatility = atr(history);
    if (!(volatility > 0)) continue;
    const next = candles[i + 1], entry = next.open;
    const stop = direction === "LONG" ? entry - STOP_ATR * volatility : entry + STOP_ATR * volatility;
    const target = direction === "LONG" ? entry + TARGET_ATR * volatility : entry - TARGET_ATR * volatility;
    position = {
      direction, entry, entryTimestamp: next.timestamp, stop, target,
      dailyDirectionAtEntry: ctx?.direction ?? null,
      dailySlopeDirectionAtEntry: ctx?.ema8SlopeDirection ?? null,
      mfePct: 0, maePct: 0
    };
  }
  if (position) {
    const last = candles.at(-1), exit = last.close;
    trades.push({
      pair, variant, direction: position.direction, entryTimestamp: position.entryTimestamp,
      entry: position.entry, exitTimestamp: last.timestamp, exit,
      reason: "end_of_sample_mark", grossPct: pct(position.direction, position.entry, exit),
      dailyDirectionAtEntry: position.dailyDirectionAtEntry,
      dailySlopeDirectionAtEntry: position.dailySlopeDirectionAtEntry,
      preDailyEmaFlip: position.dailyDirectionAtEntry !== position.direction,
      mfePct: position.mfePct, maePct: position.maePct
    });
  }
  return {
    pair, variant, bars: candles.length,
    from: new Date(candles[0].timestamp).toISOString(),
    to: new Date(candles.at(-1).timestamp).toISOString(),
    splitTimestamp, trades
  };
}
function metrics(trades, bps) {
  const returns = trades.map(t => t.grossPct - bps / 100);
  const wins = returns.filter(x => x > 0), losses = returns.filter(x => x < 0);
  const grossWin = wins.reduce((s, x) => s + x, 0);
  const grossLoss = -losses.reduce((s, x) => s + x, 0);
  let equity = 0, peak = 0, maxDrawdown = 0;
  for (const r of returns) {
    equity += r;
    peak = Math.max(peak, equity);
    maxDrawdown = Math.max(maxDrawdown, peak - equity);
  }
  return {
    trades: returns.length, wins: wins.length, losses: losses.length,
    winRatePct: returns.length ? +(wins.length / returns.length * 100).toFixed(2) : null,
    expectancyPctPerTrade: returns.length ? +mean(returns).toFixed(4) : null,
    profitFactor: grossLoss ? +(grossWin / grossLoss).toFixed(3) : grossWin ? "Infinity" : null,
    maxDrawdownTradePct: +maxDrawdown.toFixed(2),
    netTradeReturnPct: +returns.reduce((s, x) => s + x, 0).toFixed(2)
  };
}
function summarize(runs, bps) {
  const trades = runs.flatMap(x => x.trades).sort((a, b) => a.entryTimestamp - b.entryTimestamp);
  const oos = runs.flatMap(x => x.trades.filter(t => t.entryTimestamp >= x.splitTimestamp))
    .sort((a, b) => a.entryTimestamp - b.entryTimestamp);
  return {
    fullPeriod: metrics(trades, bps),
    outOfSample: metrics(oos, bps),
    outOfSampleLong: metrics(oos.filter(t => t.direction === "LONG"), bps),
    outOfSampleShort: metrics(oos.filter(t => t.direction === "SHORT"), bps),
    preDailyEmaFlipOOS: metrics(oos.filter(t => t.preDailyEmaFlip), bps),
    preDailyEmaFlipOOSTrades: oos.filter(t => t.preDailyEmaFlip).length,
    dailyAlignedOOS: metrics(oos.filter(t => t.dailyDirectionAtEntry === t.direction), bps)
  };
}
async function main() {
  const pairs = await getJson(`${API}/AssetPairs`);
  const variants = ["v29_baseline", "horizontal_20", "horizontal_20_8slope", "diagonal_pivots"];
  const runs = Object.fromEntries(variants.map(v => [v, []]));
  const coverage = [];
  for (const symbol of SYMBOLS) {
    const base = symbol === "BTC" ? "XBT" : symbol === "DOGE" ? "XDG" : symbol;
    const matches = Object.entries(pairs).filter(([, info]) =>
      info.status === "online" && [`${base}/USD`, `${base}/USDT`].includes(info.wsname?.toUpperCase()));
    matches.sort((a, b) => (a[1].wsname.endsWith("/USD") ? -1 : 1) - (b[1].wsname.endsWith("/USD") ? -1 : 1));
    if (!matches.length) { console.log(`SKIP ${symbol}: no Kraken spot pair`); continue; }
    const [key, info] = matches[0];
    await sleep(1100);
    const result = await getJson(`${API}/OHLC?pair=${encodeURIComponent(info.altname || key)}&interval=240`);
    const dataKey = Object.keys(result).find(k => k !== "last");
    const now = Date.now();
    const candles = (result[dataKey] || []).map(r => ({
      timestamp: +r[0] * 1000, open: +r[1], high: +r[2], low: +r[3], close: +r[4], volume: +r[6]
    })).filter(c => c.timestamp + INTERVAL_MS <= now).sort((a, b) => a.timestamp - b.timestamp);
    const firstValid = candles.findIndex((_, i) => dailyBars(candles.slice(0, i + 1)).length >= 25);
    if (candles.length < 200 || firstValid < 0) {
      console.log(`SKIP ${symbol}: insufficient closed bars or warm-up`);
      continue;
    }
    const splitTimestamp = candles[firstValid].timestamp
      + (candles.at(-1).timestamp - candles[firstValid].timestamp) * 0.7;
    coverage.push({
      pair: symbol, bars: candles.length, from: new Date(candles[0].timestamp).toISOString(),
      to: new Date(candles.at(-1).timestamp).toISOString(), split: new Date(splitTimestamp).toISOString()
    });
    for (const variant of variants) runs[variant].push(replay(symbol, candles, splitTimestamp, variant));
    console.log(`FETCHED ${symbol}: ${candles.length} closed 4H bars`);
  }
  if (coverage.length < 5) throw new Error(`Only ${coverage.length} pairs; need at least five`);
  const report = {
    generatedAt: new Date().toISOString(),
    source: "Kraken public Spot OHLC, 4H; closed candles only",
    methodology: {
      symbols: SYMBOLS, actualCoverage: coverage,
      warmup: "At least 25 completed UTC daily candles",
      outOfSample: "Last 30% of each pair's post-warmup history; entries allocated by entry timestamp",
      entryFill: "Next 4H candle open after the trigger candle closes",
      exits: "Identical across variants: 2x 4H ATR(14) stop / 5x 4H ATR(14) target; stop-first if both touched in a 4H bar",
      costs: "0, 10, 20 and 40 round-trip basis points deducted per completed trade",
      concurrency: "One open position per pair; isolated per-pair replay, no portfolio-wide cap or sizing",
      horizontal20: "Close must cross the previous 20 completed 4H candle high/low by at least 0.10 ATR; no EMA or Stoch direction gate",
      horizontal20_8slope: "Same horizontal breakout, but the completed daily EMA8 slope must agree; daily EMA8/21 crossover is not required",
      diagonalPivots: "Close crosses a regression through the last five confirmed 4H swing highs for LONG or lows for SHORT; pivots require two right-hand closed candles; 0.10 ATR buffer",
      v29Baseline: "Completed UTC daily EMA8/21 direction plus closed 4H Stoch RSI K <20 for LONG or >80 for SHORT",
      limitations: "OHLC-only replay, no order-book depth, actual slippage, funding, user-specific fees, portfolio simulation or intrabar sequencing beyond stop-first"
    },
    results: COST_BPS.map(bps => ({
      roundTripCostBps: bps,
      variants: Object.fromEntries(variants.map(v => [v, summarize(runs[v], bps)]))
    })),
    trades: Object.fromEntries(variants.map(v => [v, runs[v].flatMap(r => r.trades)]))
  };
  fs.mkdirSync("artifacts", { recursive: true });
  fs.writeFileSync("artifacts/price-structure-replay.json", JSON.stringify(report, null, 2));
  console.log("PRICE_STRUCTURE_REPLAY_JSON_START");
  console.log(JSON.stringify(report, null, 2));
  console.log("PRICE_STRUCTURE_REPLAY_JSON_END");
}
main().catch(error => { console.error(error); process.exitCode = 1; });
