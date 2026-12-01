#!/usr/bin/env node
/**
 * Standalone, read-only Kraken 4H replay.
 * Compares repository-era original V28 entry/exit rules with the same entries
 * plus the requested 4H EMA5/13 trade-management and Stoch exhaustion lock.
 * No exchange orders, credentials, or Supabase writes are used.
 */
import fs from "node:fs";
import path from "node:path";

const API = "https://api.kraken.com/0/public";
const INTERVAL_MS = 4 * 60 * 60 * 1000;
const SYMBOLS = ["BTC", "ETH", "SOL", "HYPE", "DOGE", "LINK", "ZEC", "VIRTUAL", "NEAR", "SUI"];
const COST_BPS = [0, 10, 20, 40]; // round-trip cost sensitivity, not assumed user fees
const MIN_RR = 1.5;

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function getJson(url) {
  let lastError;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const response = await fetch(url, { headers: { "User-Agent": "CXSwitch-V28-Replay/1.0" }, signal: AbortSignal.timeout(20000) });
      if (!response.ok) throw new Error(`HTTP ${response.status} for ${url}`);
      const json = await response.json();
      if (json.error?.length) throw new Error(json.error.join(", "));
      return json.result;
    } catch (error) {
      lastError = error;
      if (attempt < 3) await sleep(1500 * (attempt + 1));
    }
  }
  throw lastError;
}

const mean = values => values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0;
function ema(values, period) {
  if (!values.length) return [];
  const alpha = 2 / (period + 1);
  const result = [values[0]];
  for (let i = 1; i < values.length; i++) result.push(values[i] * alpha + result[i - 1] * (1 - alpha));
  return result;
}
function rsiSeries(closes, period = 14) {
  if (closes.length < period + 1) return [];
  let gain = 0, loss = 0;
  for (let i = 1; i <= period; i++) {
    const change = closes[i] - closes[i - 1];
    if (change > 0) gain += change; else loss += Math.abs(change);
  }
  gain /= period; loss /= period;
  const result = [Math.round((loss === 0 ? 100 : 100 - 100 / (1 + gain / loss)) * 10) / 10];
  for (let i = period + 1; i < closes.length; i++) {
    const change = closes[i] - closes[i - 1];
    gain = (gain * (period - 1) + Math.max(change, 0)) / period;
    loss = (loss * (period - 1) + Math.max(-change, 0)) / period;
    result.push(Math.round((loss === 0 ? 100 : 100 - 100 / (1 + gain / loss)) * 10) / 10);
  }
  return result;
}
function stochRsi(closes) {
  const rsi = rsiSeries(closes);
  if (rsi.length < 16) return { k: 50, d: 50 };
  const raw = [];
  for (let i = 13; i < rsi.length; i++) {
    const window = rsi.slice(i - 13, i + 1);
    const low = Math.min(...window), high = Math.max(...window);
    raw.push(high === low ? 50 : ((rsi[i] - low) / (high - low)) * 100);
  }
  const k = [];
  for (let i = 2; i < raw.length; i++) k.push(mean(raw.slice(i - 2, i + 1)));
  return k.length >= 3 ? { k: Math.round(k.at(-1) * 10) / 10, d: Math.round(mean(k.slice(-3)) * 10) / 10 } : { k: 50, d: 50 };
}
function atr(candles, period = 14) {
  const trs = [];
  for (let i = Math.max(1, candles.length - period); i < candles.length; i++) {
    const c = candles[i], p = candles[i - 1];
    trs.push(Math.max(c.high - c.low, Math.abs(c.high - p.close), Math.abs(c.low - p.close)));
  }
  return mean(trs);
}
function adx(candles, period = 14) {
  if (candles.length < period + 1) return 0;
  const tr = [], plus = [], minus = [];
  for (let i = 1; i < candles.length; i++) {
    const c = candles[i], p = candles[i - 1];
    tr.push(Math.max(c.high - c.low, Math.abs(c.high - p.close), Math.abs(c.low - p.close)));
    plus.push(c.high - p.high > p.low - c.low ? Math.max(c.high - p.high, 0) : 0);
    minus.push(p.low - c.low > c.high - p.high ? Math.max(p.low - c.low, 0) : 0);
  }
  const wilder = values => {
    const out = [mean(values.slice(0, period))];
    for (let i = period; i < values.length; i++) out.push((out.at(-1) * (period - 1) + values[i]) / period);
    return out;
  };
  const trSmoothed = wilder(tr), plusSmoothed = wilder(plus), minusSmoothed = wilder(minus);
  const dx = trSmoothed.map((value, i) => {
    const pdi = plusSmoothed[i] / value * 100, mdi = minusSmoothed[i] / value * 100;
    return pdi + mdi === 0 ? 0 : Math.abs(pdi - mdi) / (pdi + mdi) * 100;
  });
  return Math.round((wilder(dx).at(-1) ?? 0) * 10) / 10;
}
function aggregateDaily(candles) {
  const groups = new Map();
  for (const candle of candles) {
    const date = new Date(candle.timestamp);
    const key = `${date.getUTCFullYear()}-${date.getUTCMonth()}-${date.getUTCDate()}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(candle);
  }
  // Use completed UTC daily candles only; never read the developing day's close.
  return [...groups.values()].filter(bars => bars.length === 6).map(bars => ({
    timestamp: bars[0].timestamp, open: bars[0].open,
    high: Math.max(...bars.map(x => x.high)), low: Math.min(...bars.map(x => x.low)),
    close: bars.at(-1).close, volume: bars.reduce((sum, x) => sum + x.volume, 0)
  }));
}
function dailyDirection(candles) {
  const daily = aggregateDaily(candles);
  if (daily.length < 25) return null;
  const closes = daily.map(x => x.close);
  return ema(closes, 8).at(-1) > ema(closes, 21).at(-1) ? "LONG" : "SHORT";
}
function confirmedPivots(candles, direction) {
  const pivots = [];
  // Preserve original V28's i < length - 3 confirmation boundary.
  for (let i = 3; i < candles.length - 3; i++) {
    const c = candles[i];
    const swingLow = c.low < candles[i - 1].low && c.low < candles[i - 2].low && c.low < candles[i + 1].low && c.low < candles[i + 2].low;
    const swingHigh = c.high > candles[i - 1].high && c.high > candles[i - 2].high && c.high > candles[i + 1].high && c.high > candles[i + 2].high;
    if (direction === "LONG" && swingLow) pivots.push({ index: i, price: c.low, timestamp: c.timestamp });
    if (direction === "SHORT" && swingHigh) pivots.push({ index: i, price: c.high, timestamp: c.timestamp });
  }
  return pivots;
}
function fitTrendline(pivots) {
  const n = pivots.length;
  const sx = pivots.reduce((s, p) => s + p.index, 0);
  const sy = pivots.reduce((s, p) => s + p.price, 0);
  const sxy = pivots.reduce((s, p) => s + p.index * p.price, 0);
  const sx2 = pivots.reduce((s, p) => s + p.index * p.index, 0);
  const denominator = n * sx2 - sx * sx;
  if (!denominator) return null;
  const slope = (n * sxy - sx * sy) / denominator;
  return { slope, intercept: (sy - slope * sx) / n };
}
function evaluateEntry(candles) {
  const direction = dailyDirection(candles);
  if (!direction || candles.length < 30) return null;
  const last = candles.at(-1), previous = candles.at(-2);
  const closes = candles.map(x => x.close), price = last.close;
  const pivots = confirmedPivots(candles, direction).slice(-5);
  if (pivots.length < 3) return null;
  // Refit on confirmed pivots each bar: avoids stale array-index cache drift.
  const fit = fitTrendline(pivots);
  if (!fit) return null;
  const trendline = fit.slope * (candles.length - 1) + fit.intercept;
  if (!(trendline > 0)) return null;
  const stoch = stochRsi(closes), dist = (price - trendline) / trendline;
  const near = Math.abs(dist) < 0.012;
  const extreme = direction === "LONG" ? stoch.k < 20 : stoch.k > 80;
  const turning = direction === "LONG" ? stoch.k > stoch.d : stoch.k < stoch.d;
  const beyond = direction === "LONG" ? price > trendline * 1.008 : price < trendline * 0.992;
  const confirming = direction === "LONG" ? last.close > last.open && last.close > previous.close : last.close < last.open && last.close < previous.close;
  const closes4h = closes, e8 = ema(closes4h, 8).at(-1), e21 = ema(closes4h, 21).at(-1);
  const emaAligned = direction === "LONG" ? price > e8 && price > e21 : price < e8 && price < e21;
  const volumeUp = last.volume > mean(candles.slice(-10).map(x => x.volume)) * 1.3;
  const stochMomentum = direction === "LONG" ? stoch.k > stoch.d : stoch.k < stoch.d;
  const adxStrong = adx(candles) > 20;
  let type = null;
  if (near && extreme) type = "ENTRY_1";
  else if (near && turning && !extreme) type = "ENTRY_2";
  else if (beyond && confirming && emaAligned && (volumeUp || stochMomentum || adxStrong)) type = "ADD";
  if (!type) return null;

  const volatility = atr(candles);
  if (!(volatility > 0)) return null;
  const swingLow = Math.min(...candles.slice(-20).map(x => x.low));
  const swingHigh = Math.max(...candles.slice(-20).map(x => x.high));
  let stop, target;
  if (type === "ENTRY_1" || type === "ENTRY_2") {
    stop = direction === "LONG" ? Math.min(swingLow, price - 2 * volatility) : Math.max(swingHigh, price + 2 * volatility);
    target = direction === "LONG" ? price + 5 * volatility : price - 5 * volatility;
  } else {
    stop = direction === "LONG" ? Math.min(trendline * 0.995, price - 1.5 * volatility) : Math.max(trendline * 1.005, price + 1.5 * volatility);
    const minTarget = direction === "LONG" ? price + (price - stop) * MIN_RR : price - (stop - price) * MIN_RR;
    target = direction === "LONG" ? Math.max(swingHigh, minTarget) : Math.min(swingLow, minTarget);
  }
  const risk = direction === "LONG" ? price - stop : stop - price;
  const reward = direction === "LONG" ? target - price : price - target;
  if (!(risk > 0 && reward > 0) || reward / risk < MIN_RR) return null;
  return { direction, type, signalPrice: price, stop, target, stochK: stoch.k, stochD: stoch.d, timestamp: last.timestamp, trendline };
}
function returnPct(direction, entry, exit) {
  return (direction === "LONG" ? exit - entry : entry - exit) / entry * 100;
}
function simulate(pair, candles, withSafeguards, splitTimestamp, allowedTypes = ["ENTRY_1", "ADD"]) {
  const trades = [];
  let position = null, hysteresis = null, exhaustion = null;
  let rawCandidates = 0, internalEntry2 = 0, typeFiltered = 0, hysteresisBlocks = 0, exhaustionBlocks = 0, momentumExits = 0;
  const firstValidIndex = candles.findIndex((_, i) => aggregateDaily(candles.slice(0, i + 1)).length >= 25);
  const start = Math.max(firstValidIndex, 0);
  for (let i = start; i < candles.length - 1; i++) {
    const bar = candles[i], history = candles.slice(0, i + 1);
    const closes = history.map(x => x.close), stoch = stochRsi(closes);
    const currentDaily = dailyDirection(history);
    const e5 = ema(closes, 5).at(-1), e13 = ema(closes, 13).at(-1);
    let exitedThisBar = false;

    if (position) {
      let reason = null, exitPrice = bar.close;
      const stopHit = position.direction === "LONG" ? bar.low <= position.stop : bar.high >= position.stop;
      const targetHit = position.direction === "LONG" ? bar.high >= position.target : bar.low <= position.target;
      // Conservative assumption when both stop and target are touched in one 4H candle.
      if (stopHit) { reason = "stop"; exitPrice = position.stop; }
      else if (targetHit) { reason = "target"; exitPrice = position.target; }
      const ageHours = (bar.timestamp + INTERVAL_MS - position.entryTimestamp) / 3600000;
      const profitable = position.direction === "LONG" ? bar.close > position.entry : bar.close < position.entry;
      const reversed = currentDaily && currentDaily !== position.direction;
      const momentumDirection = e5 > e13 ? "LONG" : e5 < e13 ? "SHORT" : null;
      const momentumAligned = momentumDirection === position.direction;

      if (!reason && withSafeguards && !momentumAligned && !profitable && ageHours >= 8) {
        reason = "ema5_13_misaligned"; momentumExits++;
      }
      if (!reason && reversed && !profitable) reason = "daily_reversal";
      const oppositeExtreme = position.direction === "LONG" ? stoch.k < 20 : stoch.k > 80;
      const strongTrendAligned = currentDaily === position.direction && momentumAligned;
      if (!reason && oppositeExtreme && (!withSafeguards || (!strongTrendAligned && !( !momentumAligned && profitable)))) reason = "stoch_opposite";
      const ttlHours = position.type === "ADD" ? 4 : 24;
      if (!reason && ageHours >= ttlHours) reason = "ttl";
      if (reason) {
        trades.push({ pair, type: position.type, direction: position.direction, entryTimestamp: position.entryTimestamp, entry: position.entry, exitTimestamp: bar.timestamp + INTERVAL_MS, exit: exitPrice, reason, grossReturnPct: returnPct(position.direction, position.entry, exitPrice), ageHours });
        position = null; exitedThisBar = true;
      }
    }

    if (position || exitedThisBar) continue;
    if (withSafeguards && exhaustion) {
      const stillExtreme = exhaustion.direction === "LONG" ? stoch.k < 20 : stoch.k > 80;
      if (!stillExtreme) exhaustion = null;
    }
    const signal = evaluateEntry(history);
    if (!signal) continue;
    rawCandidates++;
    // Original V28 compatibility layer suppresses ENTRY_2 alerts. It is internal only.
    // Do not open a simulated position or consume a delivery hysteresis lock for it.
    if (signal.type === "ENTRY_2") { internalEntry2++; continue; }
    if (!allowedTypes.includes(signal.type)) { typeFiltered++; continue; }
    if (hysteresis && signal.timestamp < hysteresis.lockUntil && hysteresis.type === signal.type &&
        Math.abs(signal.signalPrice - hysteresis.price) / hysteresis.price < 0.005) {
      hysteresisBlocks++; continue;
    }
    if (withSafeguards && exhaustion && exhaustion.direction === signal.direction) {
      exhaustionBlocks++; continue;
    }

    const nextBar = candles[i + 1];
    const entry = nextBar.open; // signal on closed candle; fill at next 4H open
    const risk = signal.direction === "LONG" ? entry - signal.stop : signal.stop - entry;
    const reward = signal.direction === "LONG" ? signal.target - entry : entry - signal.target;
    if (!(risk > 0 && reward > 0) || reward / risk < MIN_RR) continue;

    position = { pair, type: signal.type, direction: signal.direction, entryTimestamp: nextBar.timestamp, entry, stop: signal.stop, target: signal.target };
    hysteresis = { type: signal.type, price: signal.signalPrice, lockUntil: signal.timestamp + (signal.type === "ADD" ? 4 : 24) * 3600000 };
    if (withSafeguards && signal.type === "ENTRY_1") exhaustion = { direction: signal.direction };
  }
  if (position) {
    const last = candles.at(-1), exit = last.close;
    trades.push({ pair, type: position.type, direction: position.direction, entryTimestamp: position.entryTimestamp, entry: position.entry, exitTimestamp: last.timestamp, exit, reason: "end_of_data", grossReturnPct: returnPct(position.direction, position.entry, exit), ageHours: (last.timestamp - position.entryTimestamp) / 3600000 });
  }
  return { pair, bars: candles.length, firstBar: candles[0].timestamp, lastBar: candles.at(-1).timestamp, rawCandidates, internalEntry2, typeFiltered, hysteresisBlocks, exhaustionBlocks, momentumExits, trades, splitTimestamp };
}
function metrics(trades, costBps) {
  const returns = trades.map(t => t.grossReturnPct - costBps / 100);
  const wins = returns.filter(x => x > 0), losses = returns.filter(x => x < 0);
  const grossWin = wins.reduce((s, x) => s + x, 0), grossLoss = -losses.reduce((s, x) => s + x, 0);
  let equity = 0, peak = 0, maxDrawdown = 0;
  for (const value of returns) { equity += value; peak = Math.max(peak, equity); maxDrawdown = Math.max(maxDrawdown, peak - equity); }
  return {
    trades: trades.length, wins: wins.length, losses: losses.length,
    winRatePct: trades.length ? +(wins.length / trades.length * 100).toFixed(2) : null,
    expectancyPctPerTrade: trades.length ? +(mean(returns)).toFixed(4) : null,
    summedTradeReturnPct: +returns.reduce((s, x) => s + x, 0).toFixed(2),
    profitFactor: grossLoss ? +(grossWin / grossLoss).toFixed(3) : (grossWin ? "Infinity" : null),
    averageWinPct: wins.length ? +mean(wins).toFixed(3) : null,
    averageLossPct: losses.length ? +mean(losses).toFixed(3) : null,
    maxDrawdownTradePct: +maxDrawdown.toFixed(2)
  };
}
async function main() {
  const assetPairs = await getJson(`${API}/AssetPairs`);
  const allRuns = [];
  for (const symbol of SYMBOLS) {
    const base = symbol === "BTC" ? "XBT" : symbol === "DOGE" ? "XDG" : symbol;
    const matches = Object.entries(assetPairs).filter(([, value]) => value.status === "online" && [`${base}/USD`, `${base}/USDT`].includes(value.wsname?.toUpperCase()));
    matches.sort((a, b) => (a[1].wsname.endsWith("/USD") ? -1 : 1) - (b[1].wsname.endsWith("/USD") ? -1 : 1));
    if (!matches.length) { console.log(`SKIP ${symbol}: no online Kraken ${base}/USD or ${base}/USDT spot pair`); continue; }
    const [pairKey, pairInfo] = matches[0];
    await sleep(1100);
    const result = await getJson(`${API}/OHLC?pair=${encodeURIComponent(pairInfo.altname || pairKey)}&interval=240`);
    const dataKey = Object.keys(result).find(key => key !== "last");
    const now = Date.now();
    const candles = (result[dataKey] || []).map(row => ({
      timestamp: Number(row[0]) * 1000, open: Number(row[1]), high: Number(row[2]),
      low: Number(row[3]), close: Number(row[4]), volume: Number(row[6])
    })).filter(c => c.timestamp + INTERVAL_MS <= now).sort((a, b) => a.timestamp - b.timestamp);
    if (candles.length < 200) { console.log(`SKIP ${symbol}: only ${candles.length} closed 4H candles`); continue; }
    const firstValid = candles.findIndex((_, i) => aggregateDaily(candles.slice(0, i + 1)).length >= 25);
    if (firstValid < 0 || candles.length - firstValid < 30) { console.log(`SKIP ${symbol}: insufficient post-warmup history`); continue; }
    const splitTimestamp = candles[firstValid].timestamp + (candles.at(-1).timestamp - candles[firstValid].timestamp) * 0.7;
    allRuns.push({
      baseline: simulate(symbol, candles, false, splitTimestamp),
      baselineEntry1Only: simulate(symbol, candles, false, splitTimestamp, ["ENTRY_1"]),
      baselineAddOnly: simulate(symbol, candles, false, splitTimestamp, ["ADD"]),
      protected: simulate(symbol, candles, true, splitTimestamp),
      protectedEntry1Only: simulate(symbol, candles, true, splitTimestamp, ["ENTRY_1"]),
      protectedAddOnly: simulate(symbol, candles, true, splitTimestamp, ["ADD"])
    });
    console.log(`FETCHED ${symbol} (${pairInfo.wsname}): ${candles.length} closed 4H bars, ${new Date(candles[0].timestamp).toISOString()} to ${new Date(candles.at(-1).timestamp).toISOString()}`);
  }
  if (allRuns.length < 5) throw new Error(`Only ${allRuns.length} supported pairs; need at least 5 to run a meaningful cross-market replay.`);

  const scenarios = [];
  for (const variant of ["baseline", "baselineEntry1Only", "baselineAddOnly", "protected", "protectedEntry1Only", "protectedAddOnly"]) {
    const trades = allRuns.flatMap(run => run[variant].trades).sort((a, b) => a.entryTimestamp - b.entryTimestamp);
    const oosTrades = allRuns.flatMap(run => run[variant].trades.filter(t => t.entryTimestamp >= run[variant].splitTimestamp));
    for (const costBps of COST_BPS) {
      scenarios.push({
        variant, roundTripCostBps: costBps,
        fullPeriod: metrics(trades, costBps),
        outOfSampleLast30Pct: metrics(oosTrades, costBps),
        byDirection: { LONG: metrics(trades.filter(t => t.direction === "LONG"), costBps), SHORT: metrics(trades.filter(t => t.direction === "SHORT"), costBps) },
        outOfSampleByDirection: { LONG: metrics(oosTrades.filter(t => t.direction === "LONG"), costBps), SHORT: metrics(oosTrades.filter(t => t.direction === "SHORT"), costBps) },
        byEntryType: { ENTRY_1: metrics(trades.filter(t => t.type === "ENTRY_1"), costBps), ADD: metrics(trades.filter(t => t.type === "ADD"), costBps) },
        outOfSampleByEntryType: { ENTRY_1: metrics(oosTrades.filter(t => t.type === "ENTRY_1"), costBps), ADD: metrics(oosTrades.filter(t => t.type === "ADD"), costBps) },
        perPair: allRuns.map(run => ({ pair: run[variant].pair, ...metrics(run[variant].trades, costBps) }))
      });
    }
  }
  const report = {
    generatedAt: new Date().toISOString(),
    source: "Kraken public Spot OHLC, interval=240 minutes, maximum recent 720 bars per pair",
    methodology: {
      warmup: "At least 25 completed UTC daily candles before signals are evaluated",
      entry: "Original V28 daily EMA8/21 direction, confirmed 4H pivots/trendline, Stoch RSI ENTRY_1 and ADD alerts; ENTRY_2 is counted as internal and suppressed by the original compatibility layer",
      trendline: "Refit on the last five confirmed pivots each closed 4H candle; no rolling-index cache reuse",
      fill: "Next 4H candle open after the signal candle closes",
      exits: "Stop/target first-touch; original daily reversal and opposite Stoch extreme; 24h ENTRY or 4h ADD TTL",
      protectedVariant: "Adds 4H EMA5/13 losing-trade exit after 8h; profitable misaligned trades are held; suppresses Stoch exit when daily and 4H momentum agree; after first ENTRY_1, blocks further entries in that direction while Stoch remains extreme. Additional diagnostic variants test ENTRY_1-only and ADD-only.",
      execution: "No order-book simulation, funding, partial fills or account sizing; cost sensitivity is deducted as round-trip basis points",
      oos: "Last 30% of each pair's post-warmup time window; fixed rules, no parameter optimisation"
    },
    coverage: allRuns.map(run => ({ pair: run.baseline.pair, bars: run.baseline.bars, from: new Date(run.baseline.firstBar).toISOString(), to: new Date(run.baseline.lastBar).toISOString(), baselineTrades: run.baseline.trades.length, baselineEntry1OnlyTrades: run.baselineEntry1Only.trades.length, baselineAddOnlyTrades: run.baselineAddOnly.trades.length, protectedTrades: run.protected.trades.length, protectedEntry1OnlyTrades: run.protectedEntry1Only.trades.length, protectedAddOnlyTrades: run.protectedAddOnly.trades.length, rawCandidates: run.baseline.rawCandidates, internalEntry2: run.baseline.internalEntry2, exhaustionBlocks: run.protected.exhaustionBlocks, momentumExits: run.protected.momentumExits })),
    scenarios
  };
  fs.mkdirSync("artifacts", { recursive: true });
  fs.writeFileSync(path.join("artifacts", "v28-kraken-replay.json"), JSON.stringify(report, null, 2));
  console.log("V28_KRAKEN_REPLAY_JSON_START");
  console.log(JSON.stringify(report, null, 2));
  console.log("V28_KRAKEN_REPLAY_JSON_END");
}
main().catch(error => { console.error(error); process.exitCode = 1; });
