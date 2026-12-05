import type { Candle } from "./kraken";

const FOUR_HOURS = 4 * 60 * 60 * 1000;
const ONE_DAY = 24 * FOUR_HOURS;
const SIGNAL_SOURCE = "choch_bearish";
const RESEARCH_TYPE = "RESEARCH_CHoCH_MACD";
const MAX_HOLD_BARS = 42;
let serviceClient: any = null;

export interface DailyCross {
  direction: "BULLISH" | "BEARISH";
  crossTimestamp: number;
  currentEma8: number;
  currentEma21: number;
  close: number;
  ageDays: number;
}
export interface BearishChochEvent {
  pair: string;
  index: number;
  signalTimestamp: number;
  candleTimestamp: number;
  close: number;
  brokenLevel: number;
  priorLow: number;
  latestHigh: number;
  atr: number;
  macdHistogramBeforeBreak: [number, number, number];
  regime: "BULLISH" | "BEARISH" | "UNAVAILABLE";
}
const mean = (xs: number[]) => xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0;

export function emaSeries(values: number[], period: number): number[] {
  if (!values.length || !Number.isInteger(period) || period < 1) return [];
  const alpha = 2 / (period + 1);
  const out = [values[0]];
  for (let i = 1; i < values.length; i++) out.push(values[i] * alpha + out[i - 1] * (1 - alpha));
  return out;
}

/** Match V29's completed UTC-day requirement: six consecutive closed 4H candles. */
export function completeDailyCandles(candles: Candle[]): Candle[] {
  const groups = new Map<number, Candle[]>();
  for (const candle of [...candles].sort((a, b) => a.timestamp - b.timestamp)) {
    const day = Math.floor(candle.timestamp / ONE_DAY) * ONE_DAY;
    const group = groups.get(day) ?? [];
    group.push(candle);
    groups.set(day, group);
  }
  return [...groups.entries()]
    .filter(([day, bars]) => bars.length === 6 && bars.every((bar, i) => bar.timestamp === day + i * FOUR_HOURS))
    .map(([timestamp, bars]) => ({
      timestamp, open: bars[0].open,
      high: Math.max(...bars.map(b => b.high)),
      low: Math.min(...bars.map(b => b.low)),
      close: bars[5].close,
      volume: bars.reduce((sum, b) => sum + b.volume, 0),
    }))
    .sort((a, b) => a.timestamp - b.timestamp);
}

/** Returns a cross on one of the last three fully closed UTC daily candles only. */
export function findRecentDailyEmaCross(candles4h: Candle[], maxAgeDays = 3): DailyCross | null {
  const daily = completeDailyCandles(candles4h);
  if (daily.length < 25) return null;
  const closes = daily.map(c => c.close);
  const ema8 = emaSeries(closes, 8), ema21 = emaSeries(closes, 21);
  const first = Math.max(1, daily.length - maxAgeDays);
  let latest: DailyCross | null = null;
  for (let i = first; i < daily.length; i++) {
    const bullish = ema8[i - 1] <= ema21[i - 1] && ema8[i] > ema21[i];
    const bearish = ema8[i - 1] >= ema21[i - 1] && ema8[i] < ema21[i];
    if (!bullish && !bearish) continue;
    latest = {
      direction: bullish ? "BULLISH" : "BEARISH",
      crossTimestamp: daily[i].timestamp + ONE_DAY,
      currentEma8: ema8[i],
      currentEma21: ema21[i],
      close: daily[i].close,
      ageDays: daily.length - 1 - i,
    };
  }
  return latest;
}

function macdHistogram(closes: number[]): number[] {
  if (closes.length < 35) return [];
  const fast = emaSeries(closes, 12), slow = emaSeries(closes, 26);
  const macd = closes.map((_, i) => fast[i] - slow[i]);
  const signal = emaSeries(macd, 9);
  return macd.map((v, i) => v - signal[i]);
}

export function isMacdHistogramContracting(histogram: number[], signalIndex: number): boolean {
  if (!Number.isInteger(signalIndex) || signalIndex < 3 || signalIndex >= histogram.length) return false;
  const a = histogram[signalIndex - 3], b = histogram[signalIndex - 2], c = histogram[signalIndex - 1];
  return Number.isFinite(a) && Number.isFinite(b) && Number.isFinite(c) && a > b && b > c && c > 0;
}
function atr14(candles: Candle[]): number {
  if (candles.length < 15) return 0;
  const ranges: number[] = [];
  for (let i = Math.max(1, candles.length - 14); i < candles.length; i++) {
    const c = candles[i], prev = candles[i - 1];
    ranges.push(Math.max(c.high - c.low, Math.abs(c.high - prev.close), Math.abs(c.low - prev.close)));
  }
  return mean(ranges);
}
interface Pivot { index: number; confirmedIndex: number; price: number; }
function confirmedPivots(candles: Candle[], kind: "HIGH" | "LOW"): Pivot[] {
  const pivots: Pivot[] = [];
  for (let i = 2; i < candles.length - 2; i++) {
    const current = candles[i];
    let isPivot = true;
    for (let j = i - 2; j <= i + 2; j++) {
      if (j === i) continue;
      if (kind === "HIGH" ? current.high <= candles[j].high : current.low >= candles[j].low) {
        isPivot = false; break;
      }
    }
    if (isPivot) pivots.push({ index: i, confirmedIndex: i + 2, price: kind === "HIGH" ? current.high : current.low });
  }
  return pivots;
}

/**
 * Same tested bearish CHoCH + MACD contraction rules used in the historical
 * research: confirmed L1-H1-L2-H2 higher-low/higher-high structure, closed
 * break below L2, and three preceding MACD histogram bars descending above zero.
 */
export function detectBearishChochMacd(pair: string, input: Candle[]): BearishChochEvent | null {
  if (!Array.isArray(input) || input.length < 40) return null;
  const candles = [...input].sort((a, b) => a.timestamp - b.timestamp);
  if (candles.some(c => ![c.timestamp,c.open,c.high,c.low,c.close,c.volume].every(Number.isFinite) || c.high < c.low || c.close <= 0)) return null;

  const index = candles.length - 1;
  const highs = confirmedPivots(candles, "HIGH"), lows = confirmedPivots(candles, "LOW");
  if (highs.length < 2 || lows.length < 2 || index < 3) return null;
  const h1 = highs[highs.length - 2], h2 = highs[highs.length - 1];
  const l1 = lows[lows.length - 2], l2 = lows[lows.length - 1];
  const priorUptrend = l1.index < h1.index && h1.index < l2.index && l2.index < h2.index &&
    l2.price > l1.price && h2.price > h1.price;
  if (!priorUptrend) return null;

  const level = l2.price;
  const crossedNow = candles[index - 1].close >= level && candles[index].close < level;
  let crossedDuringPivotConfirmation = false;
  if (h2.confirmedIndex === index && candles[index].close < level) {
    for (let j = h2.index + 1; j <= index; j++) {
      if (candles[j - 1].close >= level && candles[j].close < level) {
        crossedDuringPivotConfirmation = true; break;
      }
    }
  }
  if (!crossedNow && !crossedDuringPivotConfirmation) return null;

  const histogram = macdHistogram(candles.map(c => c.close));
  const contraction: [number, number, number] = [histogram[index - 3], histogram[index - 2], histogram[index - 1]];
  if (!isMacdHistogramContracting(histogram, index)) return null;

  const volatility = atr14(candles);
  if (!(volatility > 0)) return null;
  const daily = completeDailyCandles(candles);
  let regime: BearishChochEvent["regime"] = "UNAVAILABLE";
  if (daily.length >= 25) {
    const closes = daily.map(c => c.close);
    regime = emaSeries(closes, 8).at(-1)! > emaSeries(closes, 21).at(-1)! ? "BULLISH" : "BEARISH";
  }
  const latest = candles[index];
  return {
    pair, index, signalTimestamp: latest.timestamp + FOUR_HOURS, candleTimestamp: latest.timestamp,
    close: latest.close, brokenLevel: level, priorLow: l1.price, latestHigh: h2.price,
    atr: volatility, macdHistogramBeforeBreak: contraction, regime,
  };
}

async function getServiceClient(): Promise<any> {
  const url = (process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || "").trim().replace(/\/$/, "");
  const key = (process.env.SUPABASE_SERVICE_ROLE_KEY || "").trim();
  if (!url || !key) throw new Error("Read-only research requires Supabase service-role configuration");
  if (!serviceClient) {
    const { createClient } = await import("@supabase/supabase-js");
    serviceClient = createClient(url, key, { auth: { autoRefreshToken: false, persistSession: false } });
  }
  return serviceClient;
}
function pnlPct(direction: "LONG" | "SHORT", entry: number, exit: number): number {
  return direction === "LONG" ? (exit - entry) / entry * 100 : (entry - exit) / entry * 100;
}

async function updateOpenResearchRows(client: any, candlesByPair: Map<string, Candle[]>): Promise<void> {
  const { data, error } = await client.from("trade_history")
    .select("id,pair,entry,stop,tp2,record")
    .eq("signal_source", SIGNAL_SOURCE)
    .eq("status", "RESEARCH_OPEN")
    .limit(200);
  if (error) throw new Error("CHoCH research outcome read failed: " + error.message);

  for (const row of (data ?? []) as any[]) {
    const record = row.record && typeof row.record === "object" ? row.record : {};
    const candles = candlesByPair.get(String(row.pair)) ?? [];
    const entryTimestamp = Number(record.entryCandleTimestamp);
    const entry = Number(row.entry), stop = Number(row.stop), target = Number(row.tp2);
    if (!candles.length || !Number.isFinite(entryTimestamp) || !Number.isFinite(entry) || entry <= 0 ||
        !Number.isFinite(stop) || !Number.isFinite(target)) continue;

    let exit: { status: string; reason: string; price: number; timestamp: number } | null = null;
    let held = 0;
    for (const candle of candles.filter(c => c.timestamp >= entryTimestamp).sort((a,b)=>a.timestamp-b.timestamp)) {
      held++;
      // Conservative same-candle ordering: stop takes precedence over target.
      if (candle.high >= stop) {
        exit = { status: "RESEARCH_SL_HIT", reason: "research_stop_hit", price: stop, timestamp: candle.timestamp + FOUR_HOURS };
        break;
      }
      if (candle.low <= target) {
        exit = { status: "RESEARCH_TP_HIT", reason: "research_target_hit", price: target, timestamp: candle.timestamp + FOUR_HOURS };
        break;
      }
      if (held >= MAX_HOLD_BARS) {
        exit = { status: "RESEARCH_TIME_EXIT", reason: "research_max_hold_7d", price: candle.close, timestamp: candle.timestamp + FOUR_HOURS };
        break;
      }
    }
    if (!exit) continue;
    const pnl = pnlPct("SHORT", entry, exit.price);
    const nextRecord = { ...record, status: exit.status, exitReason: exit.reason, exitPrice: exit.price, exitTimestamp: exit.timestamp, barsHeld: held, pnlPct: pnl };
    const { error: updateError } = await client.from("trade_history")
      .update({ status: exit.status, reason: exit.reason, exit_price: exit.price, pnl, record: nextRecord })
      .eq("id", row.id).eq("signal_source", SIGNAL_SOURCE).eq("status", "RESEARCH_OPEN");
    if (updateError) throw new Error("CHoCH research outcome update failed for " + row.id + ": " + updateError.message);
    console.log("[RESEARCH CHoCH OUTCOME] " + row.pair + " " + exit.status + " pnl_pct=" + pnl.toFixed(3) + " bars=" + held + " id=" + row.id);
  }
}

async function writeChochResearchRow(
  client: any,
  event: BearishChochEvent,
  nextOpen: { timestamp: number; open: number } | null,
): Promise<boolean> {
  const filled = !!nextOpen && Number.isFinite(nextOpen.open) && nextOpen.open > 0 &&
    Number.isFinite(nextOpen.timestamp);
  const entry = filled ? nextOpen!.open : event.close;
  const entryTimestamp = filled ? nextOpen!.timestamp : null;
  const stop = entry + event.atr;
  const target = entry - 2 * event.atr;
  const id = "CHOCH_BEARISH_MACD_" + event.pair + "_" + event.signalTimestamp;
  const status = filled ? "RESEARCH_OPEN" : "RESEARCH_REFERENCE_ONLY";
  const record = {
    id, signal_source: SIGNAL_SOURCE, type: RESEARCH_TYPE, direction: "SHORT", status,
    timestamp: event.signalTimestamp, signalClose: event.close, brokenLevel: event.brokenLevel,
    priorLow: event.priorLow, latestHigh: event.latestHigh, atr14: event.atr,
    macdHistogramBeforeBreak: event.macdHistogramBeforeBreak, regime: event.regime,
    entry, entrySource: filled ? "next_4h_open" : "signal_close_reference_only",
    entryCandleTimestamp: entryTimestamp, stop, initialStop: stop, target, tp1: target, tp2: target,
    exitModel: "1x ATR stop / 2x ATR target / stop-first / max 7 days",
    readOnly: true, tradable: false,
  };
  const row = {
    id, pair: event.pair, direction: "SHORT", type: RESEARCH_TYPE,
    entry, stop, initial_stop: stop, tp1: target, tp2: target,
    status, reason: "Read-only bearish 4H CHoCH + pre-break MACD contraction; no exchange order or V29 state change",
    signal_timestamp: event.signalTimestamp, exit_price: null, pnl: null,
    regime: event.regime, record, signal_source: SIGNAL_SOURCE,
  };
  const { data, error } = await client.from("trade_history")
    .upsert(row, { onConflict: "id", ignoreDuplicates: true })
    .select("id");
  if (error) throw new Error("CHoCH research trade_history write failed for " + id + ": " + error.message);
  return Array.isArray(data) && data.length > 0;
}

async function claimRegimeCross(client: any, key: string, value: unknown): Promise<boolean> {
  const { data, error } = await client.rpc("cxswitch_kv_claim", {
    p_key: key, p_value: value, p_expires_at: null,
  });
  if (error) throw new Error("Persistent regime alert dedupe claim failed: " + error.message);
  return data === true;
}

async function sendRegimeAlert(client: any, cross: DailyCross, key: string): Promise<void> {
  const token = process.env.TELEGRAM_BOT_TOKEN, chatId = process.env.TELEGRAM_CHAT_ID;
  if (!token || !chatId) throw new Error("Telegram bot credentials are not configured");
  const response = await fetch("https://api.telegram.org/bot" + token + "/sendMessage", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      chat_id: chatId,
      text: [
        cross.direction === "BULLISH" ? "🟢" : "🔴",
        "CX SWITCH — BTC DAILY REGIME CROSS",
        "Daily EMA8 crossed " + (cross.direction === "BULLISH" ? "ABOVE" : "BELOW") + " EMA21.",
        "Close: " + cross.close.toFixed(2),
        "EMA8: " + cross.currentEma8.toFixed(2) + " · EMA21: " + cross.currentEma21.toFixed(2),
        "Completed UTC day: " + new Date(cross.crossTimestamp).toISOString().slice(0, 10),
        "Regime heads-up only. This does not create or gate a V29 trade.",
      ].join("\n"),
    }),
    signal: AbortSignal.timeout(6000),
  });
  const body = await response.text().catch(() => "");
  let payload: any = null;
  try { payload = JSON.parse(body); } catch { /* invalid body handled below */ }
  if (!response.ok || payload?.ok !== true) {
    if (response.status >= 400 && response.status < 500) {
      await client.from("cxswitch_kv").delete().eq("key", key);
    }
    throw new Error("Regime Telegram send failed (" + response.status + "): " + body.slice(0, 240));
  }
  const { error } = await client.from("cxswitch_kv")
    .update({
      value: { kind: "regime_cross", state: "sent", direction: cross.direction, crossTimestamp: cross.crossTimestamp },
      updated_at: new Date().toISOString(),
    }).eq("key", key);
  if (error) console.warn("[REGIME WATCH] Telegram accepted but dedupe status update failed: " + error.message);
  console.log("[REGIME WATCH] Telegram accepted cross=" + cross.direction + " message_id=" + String(payload.result?.message_id ?? "unknown"));
}

export interface ReadOnlyObserverInput {
  candlesByPair: Map<string, Candle[]>;
  getNext4hOpen: (pair: string) => Promise<{ timestamp: number; open: number } | null>;
  now?: number;
}

/** Observation-only hook. It never writes active_signals, signal_history, market data, or trade alerts. */
export async function runReadOnlyResearchObservers(input: ReadOnlyObserverInput): Promise<void> {
  const now = input.now ?? Date.now();
  let client: any = null;
  let persistenceError: string | null = null;
  try {
    client = await getServiceClient();
    await updateOpenResearchRows(client, input.candlesByPair);
  } catch (error) {
    persistenceError = String(error);
    console.error("[RESEARCH CHoCH] Existing research outcomes could not be updated: " + persistenceError);
  }

  if (client) {
    for (const [pair, candles] of input.candlesByPair.entries()) {
      const event = detectBearishChochMacd(pair, candles);
      if (!event) continue;
      try {
        const nextOpen = await input.getNext4hOpen(pair).catch(error => {
          console.warn("[RESEARCH CHoCH] " + pair + " next 4H open unavailable; recording close reference: " + String(error));
          return null;
        });
        const inserted = await writeChochResearchRow(client, event, nextOpen);
        if (inserted) {
          const entry = nextOpen?.open ?? event.close;
          console.log("[RESEARCH CHoCH] logged source=" + SIGNAL_SOURCE + " pair=" + pair +
            " direction=SHORT signal_close=" + event.close + " entry=" + entry +
            " stop=" + (entry + event.atr) + " target=" + (entry - 2 * event.atr) +
            " regime=" + event.regime + " id=CHOCH_BEARISH_MACD_" + pair + "_" + event.signalTimestamp);
        }
      } catch (error) {
        console.error("[RESEARCH CHoCH] " + pair + " persistence failed; V29 remains unaffected: " + String(error));
      }
    }
  }

  const btcCandles = input.candlesByPair.get("BTC") ?? [];
  const btcDaily = completeDailyCandles(btcCandles);
  const cross = findRecentDailyEmaCross(btcCandles, 3);
  let line = "[REGIME WATCH] BTC daily EMA8/21 cross=UNAVAILABLE";
  if (btcDaily.length >= 25) {
    const closes = btcDaily.map(c => c.close);
    const e8 = emaSeries(closes, 8).at(-1)!;
    const e21 = emaSeries(closes, 21).at(-1)!;
    const bias = e8 > e21 ? "BULLISH" : "BEARISH";
    line = "[REGIME WATCH] BTC daily EMA8/21 bias=" + bias +
      " ema8=" + e8.toFixed(2) + " ema21=" + e21.toFixed(2) +
      " cross_3d=" + (cross ? cross.direction + "@" + new Date(cross.crossTimestamp).toISOString() : "NONE") +
      " dailyBars=" + btcDaily.length;
  } else if (persistenceError) {
    line += " reason=" + persistenceError.slice(0, 100);
  }

  if (cross) {
    try {
      client ??= await getServiceClient();
      const tokenReady = Boolean(process.env.TELEGRAM_BOT_TOKEN && process.env.TELEGRAM_CHAT_ID);
      if (!tokenReady) {
        line += " alert=TELEGRAM_NOT_CONFIGURED";
      } else {
        const key = "cxswitch:regime-cross:BTC:" + cross.direction + ":" + cross.crossTimestamp;
        const claimed = await claimRegimeCross(client, key, {
          kind: "regime_cross", state: "claimed", direction: cross.direction,
          crossTimestamp: cross.crossTimestamp, createdAt: now,
        });
        if (!claimed) line += " alert=DUPLICATE_SUPPRESSED";
        else {
          try {
            await sendRegimeAlert(client, cross, key);
            line += " alert=SENT";
          } catch (error) {
            line += " alert=SEND_FAILED";
            console.error("[REGIME WATCH] Cross alert send failed: " + String(error));
          }
        }
      }
    } catch (error) {
      line += " alert=CLAIM_FAILED";
      console.error("[REGIME WATCH] Cross alert claim failed: " + String(error));
    }
  } else {
    line += " alert=NONE";
  }
  console.log(line);
}
