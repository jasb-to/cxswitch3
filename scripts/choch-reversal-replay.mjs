#!/usr/bin/env node
/**
 * Historical 1H/4H CHoCH research replay.
 * Read-only Binance Vision spot OHLC data; no credentials, production imports,
 * trading orders, or changes to the V29 strategy.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import {
  atrSeries,
  detectChochEvents,
  selectVariantEvents,
  CHOCH_VARIANTS,
} from '../lib/choch-reversal-research.mjs';

const SYMBOLS = ['BTCUSDT','ETHUSDT','SOLUSDT','DOGEUSDT','LINKUSDT','ZECUSDT','NEARUSDT','SUIUSDT','VIRTUALUSDT','HYPEUSDT'];
const TIMEFRAMES = [
  { key: '4h', interval: '4h', ms: 4 * 60 * 60 * 1000, hours: 4, firstMonth: '2021-01', lastMonth: '2026-11', symbols: SYMBOLS },
  { key: '1h', interval: '1h', ms: 60 * 60 * 1000, hours: 1, firstMonth: '2023-01', lastMonth: '2026-11', symbols: SYMBOLS },
];
const DAYS_TO_SCORE = 7;
const PIVOT_LEFT = 2;
const PIVOT_RIGHT = 2;
const BREAK_BUFFER_ATR = 0;
const LABEL_FAVOURABLE_ATR = 2;
const LABEL_ADVERSE_ATR = 1;
const SIGNAL_TARGET_ATR = 2;
const SIGNAL_STOP_ATR = 1;

const iso = t => new Date(t).toISOString();
const mean = a => a.length ? a.reduce((x, y) => x + y, 0) / a.length : null;
const median = a => {
  if (!a.length) return null;
  const v = [...a].sort((x, y) => x - y);
  return v.length % 2 ? v[(v.length - 1) / 2] : (v[v.length / 2 - 1] + v[v.length / 2]) / 2;
};
const pct = x => x === null ? null : +x.toFixed(2);

function monthRange(first, last) {
  const out = [];
  let [year, month] = first.split('-').map(Number);
  const [endYear, endMonth] = last.split('-').map(Number);
  while (year < endYear || (year === endYear && month <= endMonth)) {
    out.push(year + "-" + String(month).padStart(2, "0"));
    month++;
    if (month === 13) { month = 1; year++; }
  }
  return out;
}

async function pool(items, limit, fn) {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (true) {
      const i = next++;
      if (i >= items.length) return;
      await fn(items[i], i);
    }
  }));
}

async function readArchive(url, tmp, file, intervalMs) {
  const response = await fetch(url, {
    signal: AbortSignal.timeout(45000),
    headers: { 'User-Agent': 'CXSwitch-CHoCH-Research/1.0' },
  });
  if (response.status === 404) return { missing: true, rows: [] };
  if (!response.ok) throw new Error("HTTP " + response.status + " " + url);
  const zip = path.join(tmp, file);
  fs.writeFileSync(zip, Buffer.from(await response.arrayBuffer()));
  const csv = execFileSync('unzip', ['-p', zip], { encoding: 'utf8', maxBuffer: 100 * 1024 * 1024 });
  const rows = [];
  for (const line of csv.trim().split(/\r?\n/)) {
    const v = line.split(',');
    if (v.length < 6) continue;
    let timestamp = Number(v[0]);
    if (timestamp > 1e14) timestamp /= 1000;
    const candle = {
      timestamp,
      open: Number(v[1]),
      high: Number(v[2]),
      low: Number(v[3]),
      close: Number(v[4]),
      volume: Number(v[5]),
    };
    if (!Number.isFinite(timestamp) || ![candle.open,candle.high,candle.low,candle.close,candle.volume].every(Number.isFinite)) continue;
    if (candle.close <= 0 || candle.high < candle.low || candle.timestamp % intervalMs !== 0) continue;
    rows.push(candle);
  }
  fs.rmSync(zip, { force: true });
  return { missing: false, rows };
}

async function loadSymbol(symbol, tf) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cx-choch-'));
  const allRows = [];
  const archiveStats = [];
  const months = monthRange(tf.firstMonth, tf.lastMonth);
  await pool(months, 4, async month => {
    const file = symbol + "-" + tf.interval + "-" + month + ".zip";
    const url = "https://data.binance.vision/data/spot/monthly/klines/" + symbol + "/" + tf.interval + "/" + file;
    try {
      const result = await readArchive(url, tmp, file, tf.ms);
      archiveStats.push({ month, missing: result.missing, rows: result.rows.length });
      allRows.push(...result.rows);
    } catch (error) {
      archiveStats.push({ month, error: String(error).slice(0, 180) });
    }
  });

  // Monthly archives stop in November; add the completed UTC days available for December.
  const recentDays = ['2026-12-01','2026-12-02','2026-12-03','2026-12-04'];
  await pool(recentDays, 2, async date => {
    const file = symbol + "-" + tf.interval + "-" + date + ".zip";
    const url = "https://data.binance.vision/data/spot/daily/klines/" + symbol + "/" + tf.interval + "/" + file;
    try {
      const result = await readArchive(url, tmp, file, tf.ms);
      archiveStats.push({ date, missing: result.missing, rows: result.rows.length });
      allRows.push(...result.rows);
    } catch (error) {
      archiveStats.push({ date, error: String(error).slice(0, 180) });
    }
  });
  fs.rmSync(tmp, { recursive: true, force: true });

  allRows.sort((a, b) => a.timestamp - b.timestamp);
  const unique = [];
  for (const candle of allRows) {
    if (!unique.length || unique.at(-1).timestamp !== candle.timestamp) unique.push(candle);
  }
  const now = Date.now();
  const closed = unique.filter(c => c.timestamp + tf.ms <= now);
  const minBars = Math.ceil((DAYS_TO_SCORE + 30) * 24 / tf.hours);
  if (closed.length < minBars) {
    return {
      candles: [],
      coverage: {
        symbol, timeframe: tf.key, bars: closed.length,
        from: closed[0] ? iso(closed[0].timestamp) : null,
        to: closed.at(-1) ? iso(closed.at(-1).timestamp) : null,
        monthsAvailable: archiveStats.filter(x => !x.missing && !x.error).length,
        monthsMissing: archiveStats.filter(x => x.missing).length,
        archiveErrors: archiveStats.filter(x => x.error).slice(0, 4),
        skipped: "Only " + closed.length + " closed candles; insufficient history",
      },
    };
  }
  return {
    candles: closed,
    coverage: {
      symbol, timeframe: tf.key, bars: closed.length,
      from: iso(closed[0].timestamp), to: iso(closed.at(-1).timestamp),
      monthsAvailable: archiveStats.filter(x => !x.missing && !x.error).length,
      monthsMissing: archiveStats.filter(x => x.missing).length,
      archiveErrors: archiveStats.filter(x => x.error).slice(0, 4),
    },
  };
}

function findActionablePivots(bars, direction, horizonBars) {
  const atr = atrSeries(bars);
  const pivots = [];
  for (let i = PIVOT_LEFT; i < bars.length - PIVOT_RIGHT - horizonBars; i++) {
    const candle = bars[i];
    let pivot = true;
    for (let j = i - PIVOT_LEFT; j <= i + PIVOT_RIGHT; j++) {
      if (j === i) continue;
      if (direction === 'LONG' ? candle.low >= bars[j].low : candle.high <= bars[j].high) {
        pivot = false; break;
      }
    }
    if (!pivot || !(atr[i] > 0)) continue;
    const target = direction === 'LONG'
      ? candle.low + LABEL_FAVOURABLE_ATR * atr[i]
      : candle.high - LABEL_FAVOURABLE_ATR * atr[i];
    const stop = direction === 'LONG'
      ? candle.low - LABEL_ADVERSE_ATR * atr[i]
      : candle.high + LABEL_ADVERSE_ATR * atr[i];
    let outcome = null;
    const confirmIndex = i + PIVOT_RIGHT;
    const end = Math.min(bars.length - 1, confirmIndex + horizonBars);
    for (let j = confirmIndex + 1; j <= end; j++) {
      const c = bars[j];
      let stopHit, targetHit;
      if (direction === 'LONG') {
        stopHit = c.open <= stop || c.low <= stop;
        targetHit = c.open >= target || c.high >= target;
      } else {
        stopHit = c.open >= stop || c.high >= stop;
        targetHit = c.open <= target || c.low <= target;
      }
      if (stopHit && targetHit) { outcome = 'STOP_FIRST_SAME_CANDLE'; break; }
      if (stopHit) { outcome = 'STOP'; break; }
      if (targetHit) { outcome = 'TARGET'; break; }
    }
    if (outcome === 'TARGET') pivots.push({ pivotIndex: i, confirmIndex, direction, timestamp: candle.timestamp });
  }
  const unique = [];
  for (const pivot of pivots) {
    if (!unique.length || pivot.pivotIndex - unique.at(-1).pivotIndex > 12) unique.push(pivot);
  }
  return unique;
}

function forwardOutcome(bars, index, direction, atr, tf, horizonBars) {
  if (index + 1 >= bars.length || !(atr > 0)) return null;
  const entryIndex = index + 1;
  const entry = bars[entryIndex].open;
  const stop = direction === 'LONG' ? entry - SIGNAL_STOP_ATR * atr : entry + SIGNAL_STOP_ATR * atr;
  const target = direction === 'LONG' ? entry + SIGNAL_TARGET_ATR * atr : entry - SIGNAL_TARGET_ATR * atr;
  const end = Math.min(bars.length - 1, index + horizonBars);
  let mfe = 0, mae = 0, exit = null, exitReason = 'TIME';
  const closeAt = n => index + n < bars.length ? bars[index + n].close : null;
  for (let j = entryIndex; j <= end; j++) {
    const c = bars[j];
    mfe = Math.max(mfe, direction === 'LONG' ? (c.high - entry) / atr : (entry - c.low) / atr);
    mae = Math.max(mae, direction === 'LONG' ? (entry - c.low) / atr : (c.high - entry) / atr);
    let stopHit, targetHit;
    if (direction === 'LONG') {
      stopHit = c.open <= stop || c.low <= stop;
      targetHit = c.open >= target || c.high >= target;
    } else {
      stopHit = c.open >= stop || c.high >= stop;
      targetHit = c.open <= target || c.low <= target;
    }
    if (stopHit && targetHit) { exit = stop; exitReason = 'STOP_FIRST_SAME_CANDLE'; break; }
    if (stopHit) { exit = c.open <= stop || (direction === 'SHORT' && c.open >= stop) ? c.open : stop; exitReason = 'STOP'; break; }
    if (targetHit) { exit = c.open >= target && direction === 'LONG' || c.open <= target && direction === 'SHORT' ? c.open : target; exitReason = 'TARGET'; break; }
  }
  if (exit === null) exit = bars[end].close;
  const signedReturn = direction === 'LONG' ? (exit - entry) / entry * 100 : (entry - exit) / entry * 100;
  const oneDayClose = closeAt(Math.round(24 / tf.hours));
  const threeDayClose = closeAt(Math.round(72 / tf.hours));
  const sevenDayClose = closeAt(Math.round(168 / tf.hours));
  const directionalClose = close => close === null ? null : (direction === 'LONG' ? close - entry : entry - close) / entry * 100;
  return {
    exitReason,
    netBeforeCostsPct: signedReturn,
    netRBeforeCosts: signedReturn * entry / (100 * atr),
    entry,
    atr,
    targetBeforeStop: exitReason === 'TARGET',
    mfeAtr: mfe,
    maeAtr: mae,
    close1dPct: directionalClose(oneDayClose),
    close3dPct: directionalClose(threeDayClose),
    close7dPct: directionalClose(sevenDayClose),
  };
}

function matchOneToOne(events, pivots, horizonBars) {
  const alerts = [...events].sort((a, b) => a.index - b.index);
  const candidates = pivots.map(p => ({ ...p, used: false })).sort((a, b) => a.confirmIndex + horizonBars - (b.confirmIndex + horizonBars));
  const matches = [];
  for (const event of alerts) {
    const pivot = candidates.find(p => !p.used && event.index >= p.confirmIndex && event.index <= p.confirmIndex + horizonBars);
    if (pivot) {
      pivot.used = true;
      matches.push({ event, pivot, delayHours: (event.index - pivot.pivotIndex) * (event.timeframeHours ?? 1) });
    }
  }
  return matches;
}

function tradeStats(outcomes, costBps = 0) {
  const returns = outcomes.map(o =>
    o.netRBeforeCosts - costBps * o.entry / (10000 * o.atr)
  );
  const gains = returns.filter(x => x > 0);
  const losses = returns.filter(x => x < 0);
  const grossProfit = gains.reduce((s, x) => s + x, 0);
  const grossLoss = -losses.reduce((s, x) => s + x, 0);
  return {
    winRatePct: returns.length ? pct(gains.length / returns.length * 100) : null,
    expectancyR: pct(mean(returns)),
    profitFactor: grossLoss > 0 ? pct(grossProfit / grossLoss) : null,
  };
}

function quarterBreakdown(events, bars, direction, tf, horizonBars) {
  const groups = new Map();
  for (const event of events) {
    const d = new Date(bars[event.index].timestamp);
    const key = d.getUTCFullYear() + "-Q" + (Math.floor(d.getUTCMonth() / 3) + 1);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(event);
  }
  return Object.fromEntries([...groups.entries()].sort((a,b)=>a[0].localeCompare(b[0])).map(([key, rows]) => {
    const outcomes = rows.map(e => forwardOutcome(bars, e.index, direction, e.atr, tf, horizonBars)).filter(Boolean);
    const targetFirst = outcomes.filter(o => o.targetBeforeStop).length;
    return [key, {
      alerts: rows.length,
      target2AtrBeforeStop1AtrPct: outcomes.length ? pct(targetFirst / outcomes.length * 100) : null,
      meanDirectionalClose3dPct: pct(mean(outcomes.map(o=>o.close3dPct).filter(Number.isFinite))),
      tradeStatsGross: tradeStats(outcomes),
      tradeStats20bps: tradeStats(outcomes, 20),
      tradeStats40bps: tradeStats(outcomes, 40),
    }];
  }));
}

function summarizeVariant(events, pivots, bars, direction, tf, horizonBars) {
  const matureEvents = events.filter(e => e.index + horizonBars < bars.length);
  const matches = matchOneToOne(matureEvents, pivots, horizonBars);
  const outcomes = matureEvents.map(e => ({ event: e, outcome: forwardOutcome(bars, e.index, direction, e.atr, tf, horizonBars) })).filter(x => x.outcome);
  const clean = outcomes.filter(x => x.outcome.targetBeforeStop).length;
  const rawTradeOutcomes = outcomes.map(x => x.outcome);
  const close1d = outcomes.map(x => x.outcome.close1dPct).filter(Number.isFinite);
  const close3d = outcomes.map(x => x.outcome.close3dPct).filter(Number.isFinite);
  const mfe = outcomes.map(x => x.outcome.mfeAtr);
  const mae = outcomes.map(x => x.outcome.maeAtr);
  const delays = matches.map(m => (m.event.index - m.pivot.pivotIndex) * tf.hours);
  return {
    alerts: matureEvents.length,
    matchedTurnarounds: matches.length,
    recallPct: pivots.length ? pct(matches.length / pivots.length * 100) : null,
    alertToLocalLabelMatchPct: matureEvents.length ? pct(matches.length / matureEvents.length * 100) : null,
    medianDelayHours: median(delays),
    target2AtrBeforeStop1AtrPct: matureEvents.length ? pct(clean / matureEvents.length * 100) : null,
    meanDirectionalClose1dPct: pct(mean(close1d)),
    meanDirectionalClose3dPct: pct(mean(close3d)),
    close3dSampleSize: close3d.length,
    medianMfeAtr: pct(median(mfe)),
    medianMaeAtr: pct(median(mae)),
    tradeStatsGross: tradeStats(rawTradeOutcomes),
    tradeStats20bps: tradeStats(rawTradeOutcomes, 20),
    tradeStats40bps: tradeStats(rawTradeOutcomes, 40),
    byQuarter: quarterBreakdown(matureEvents, bars, direction, tf, horizonBars),
  };
}

function evaluatePair(symbol, tf, bars) {
  const horizonBars = Math.round(DAYS_TO_SCORE * 24 / tf.hours);
  const baseEvents = detectChochEvents(bars, {
    left: PIVOT_LEFT, right: PIVOT_RIGHT, breakBufferAtr: BREAK_BUFFER_ATR, minimumRsiDivergence: 2,
  });
  const result = { symbol, timeframe: tf.key, directions: {} };
  for (const direction of ['LONG', 'SHORT']) {
    const events = baseEvents.filter(e => e.direction === direction).map(e => ({ ...e, timeframeHours: tf.hours }));
    const pivots = findActionablePivots(bars, direction, horizonBars);
    const variants = {};
    for (const variant of CHOCH_VARIANTS) {
      const selected = selectVariantEvents(events, variant);
      variants[variant] = summarizeVariant(selected, pivots, bars, direction, tf, horizonBars);
    }
    result.directions[direction] = { actionableLocalTurnarounds: pivots.length, variants };
  }
  return result;
}

function aggregatePairs(results, timeframe) {
  const pairs = results.filter(r => r.timeframe === timeframe.key);
  const output = {};
  for (const direction of ['LONG', 'SHORT']) {
    output[direction] = {};
    const totalPivots = pairs.reduce((s, p) => s + p.directions[direction].actionableLocalTurnarounds, 0);
    for (const variant of CHOCH_VARIANTS) {
      const rows = pairs.map(p => p.directions[direction].variants[variant]);
      const alerts = rows.reduce((s, x) => s + x.alerts, 0);
      const matched = rows.reduce((s, x) => s + x.matchedTurnarounds, 0);
      const delays = rows.flatMap(x => x.medianDelayHours === null ? [] : [x.medianDelayHours]);
      const totalQuality = rows.reduce((s, x) => s + (x.target2AtrBeforeStop1AtrPct ?? 0) * x.alerts, 0);
      const close3SampleSize = rows.reduce((s, x) => s + x.close3dSampleSize, 0);
      const close3Weighted = rows.reduce((s, x) => s + (x.meanDirectionalClose3dPct ?? 0) * x.close3dSampleSize, 0);
      output[direction][variant] = {
        alerts,
        matchedTurnarounds: matched,
        recallPct: totalPivots ? pct(matched / totalPivots * 100) : null,
        alertToLocalLabelMatchPct: alerts ? pct(matched / alerts * 100) : null,
        medianPairDelayHours: median(delays),
        target2AtrBeforeStop1AtrPct: alerts ? pct(totalQuality / alerts) : null,
        meanDirectionalClose3dPct: close3SampleSize ? pct(close3Weighted / close3SampleSize) : null,
      };
    }
  }
  return output;
}

async function runTimeframe(tf) {
  const results = [], coverage = [];
  for (const symbol of tf.symbols) {
    const loaded = await loadSymbol(symbol, tf);
    coverage.push(loaded.coverage);
    if (loaded.candles.length) {
      console.log("DATA " + tf.key + " " + symbol + ": " + loaded.candles.length + " closed candles " + loaded.coverage.from + " → " + loaded.coverage.to);
      results.push(evaluatePair(symbol, tf, loaded.candles));
    } else {
      console.log("SKIP " + tf.key + " " + symbol + ": " + loaded.coverage.skipped);
    }
  }
  return { coverage, results, aggregate: aggregatePairs(results, tf) };
}

export async function main() {
  const runs = {};
  for (const tf of TIMEFRAMES) {
    console.log("\n===== CHoCH " + tf.key + " replay (" + tf.firstMonth + " to 2026-12-04) =====");
    runs[tf.key] = await runTimeframe(tf);
  }
  const report = {
    generatedAt: new Date().toISOString(),
    dataSource: 'Binance Vision public Spot klines',
    methodology: {
      timeframes: {
        '4h': 'January 2021 through latest completed 4H candle available on December 4, 2026',
        '1h': 'January 2023 through latest completed 1H candle available on December 4, 2026',
      },
      universe: SYMBOLS,
      chochDefinition: 'Bullish: confirmed H1-L1-H2-L2 sequence where H2 < H1 and L2 < L1, then a closed candle crosses above H2. Bearish: confirmed L1-H1-L2-H2 sequence where L2 > L1 and H2 > H1, then a closed candle crosses below L2.',
      pivots: 'Strict 2-left/2-right local highs/lows. A pivot is unavailable until its two right-hand candles have closed. No intrabar/wick-only CHoCH alerts.',
      rsiDivergence: 'RSI(14) at the two most recent price swing lows/highs; bullish divergence requires a lower price low and RSI at least 2 points higher; bearish is the inverse.',
      macdContraction: 'MACD(12,26,9) histogram contracts for three consecutive closed candles BEFORE the CHoCH candle and remains below zero for bullish / above zero for bearish. The CHoCH candle itself is excluded.',
      variants: CHOCH_VARIANTS,
      label: 'A confirmed 2+2 swing pivot is locally actionable when price reaches +2 pre-pivot ATR before -1 ATR within seven days after pivot confirmation. Labels are only for scoring and never enter the detector.',
      signalQuality: 'Each signal is evaluated at the next candle open. Target is +2 ATR and stop -1 ATR; if both touch in one candle, stop is counted first. This is a forward-quality diagnostic, not a full portfolio or production execution backtest.',
      matching: 'Greedy one-to-one matching: each alert and each actionable local pivot can be matched once, with alerts required between pivot confirmation and seven days later.',
      limitations: 'Spot OHLC only; no funding, spread, order book, liquidation data, portfolio limits, or live execution. Fee-adjusted R is a per-alert diagnostic with 20/40 bps assumed round-trip cost, not a portfolio backtest. Local swing labels share confirmed pivot structure with the detector, so alertToLocalLabelMatchPct is not independent predictive precision. The 1H and 4H samples have different start dates and are not directly pooled.',
    },
    parameters: { left: PIVOT_LEFT, right: PIVOT_RIGHT, breakBufferAtr: BREAK_BUFFER_ATR, signalTargetAtr: SIGNAL_TARGET_ATR, signalStopAtr: SIGNAL_STOP_ATR },
    timeframes: Object.fromEntries(Object.entries(runs).map(([key, value]) => [key, {
      coverage: value.coverage,
      aggregate: value.aggregate,
      perPair: value.results,
    }])),
  };
  fs.mkdirSync('artifacts', { recursive: true });
  fs.writeFileSync('artifacts/choch-reversal-replay.json', JSON.stringify(report, null, 2));
  console.log('CHOCH_REPLAY_AGGREGATE', JSON.stringify(Object.fromEntries(Object.entries(runs).map(([key, value]) => [key, value.aggregate])), null, 2));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => { console.error(error); process.exitCode = 1; });
}
