// lib/state.ts — canonical state for the V29 single-entry/single-target lifecycle.

import { Redis } from "./supabase-kv";
import { createClient } from "@supabase/supabase-js";
import { Signal } from "./strategy";
import { createSerialQueue } from "./serial-queue";

const redis = new Redis();
// Serialize signal-history read/modify/write transactions within this runtime.
// The cron's distributed lock prevents overlapping cron instances; this queue
// prevents concurrent pair tasks in one invocation from overwriting each other.
const runSignalHistoryMutation = createSerialQueue();

const LEGACY_SIGNALS_KEY = "cxswitch:signals";
const LEGACY_TRADES_KEY = "cxswitch:active_trades";
const ACTIVE_SIGNALS_KEY = "cxswitch:active_signals";
const SIGNAL_HISTORY_KEY = "cxswitch:signal_history";
const LATEST_ALERTS_KEY = "cxswitch:latest_alerts";
const CARD_RESETS_KEY = "cxswitch:card_resets";
const MARKET_KEY = "cxswitch:market";
const CRON_KEY = "cxswitch:last_cron";
const CRON_LOCK_KEY = "cxswitch:cron_lock";
const CRON_LOCK_TTL_SECONDS = 120;
const SNAPSHOT_KEY = "cxswitch:dashboard_snapshot";
const MIGRATION_FLAG_KEY = "cxswitch:migrated_v01";
const LAYERBASE_MIGRATION_FLAG_KEY = "cxswitch:migrated_to_layerbase_v1";
const COOLDOWN_KEY = "cxswitch:cooldowns";
const EXIT_ALERT_COOLDOWNS_KEY = "cxswitch:exit_alert_cooldowns";
const TELEGRAM_ALERT_KEY_PREFIX = "cxswitch:telegram_alert:";
const ONE_TIME_BTC_SHORT_CLEANUP_KEY = "cxswitch:cleanup:btc_short_20260923";
const TELEGRAM_ALERT_TTL_SECONDS = 60*60*6;
const CLEANUP_KEY = "cxswitch:cleanup:bandwidth_20261002_v1";
const LEGACY_1D_LOG_KEY = "cxswitch:1d_trend_log_v2";

// Legacy V28 caches retained for compatibility/reset cleanup only; V29 does not read or write them.
const STRATEGY_TRENDLINE_KEY="cxswitch:v28_trendline_state";
const STRATEGY_HYSTERESIS_KEY="cxswitch:v28_hysteresis_state";
export async function getTrendlineState():Promise<Record<string,unknown>>{return (await redis.get<Record<string,unknown>>(STRATEGY_TRENDLINE_KEY))??{};}
export async function setTrendlineState(v:Record<string,unknown>):Promise<void>{if(await redis.set(STRATEGY_TRENDLINE_KEY,v)!=="OK")throw new Error("V28 trendline persistence failed");}
export async function getHysteresisState():Promise<Record<string,unknown>>{return (await redis.get<Record<string,unknown>>(STRATEGY_HYSTERESIS_KEY))??{};}
export async function setHysteresisState(v:Record<string,unknown>):Promise<void>{if(await redis.set(STRATEGY_HYSTERESIS_KEY,v)!=="OK")throw new Error("V28 hysteresis persistence failed");}


let signalHistoryClient: any = null;
function getSignalHistoryClient(): any {
  if (signalHistoryClient) return signalHistoryClient;
  const url = process.env.SUPABASE_URL?.trim().replace(/\/$/, "");
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (!url || !key) throw new Error("Permanent signal history requires SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY");
  signalHistoryClient = createClient(url, key, { auth: { autoRefreshToken: false, persistSession: false } });
  return signalHistoryClient;
}
const SIGNAL_HISTORY_MAX = 100;
const DASHBOARD_HISTORY_MAX = 150;
const HISTORY_CACHE_MIGRATED_KEY = "cxswitch:signal_history_cache_v1";
async function getSignalHistoryEntry(id: string): Promise<SignalHistoryEntry | undefined> {
  const { data, error } = await getSignalHistoryClient().from("signal_history_log")
    .select("record").eq("id", id).maybeSingle();
  if (error) throw new Error(`Permanent signal history lookup failed: ${error.message}`);
  return data?.record as SignalHistoryEntry | undefined;
}

// These cleanup markers are permanent one-time migrations. Cache successful checks
// within a warm serverless instance so every state read does not issue extra KV queries.
let btcShortCleanupVerified = false;
let historyCleanupVerified = false;
let historyCacheVerified = false;

export interface ActiveTrade {
  id: string; pair: string; direction: "LONG" | "SHORT"; type: "ENTRY_1" | "ENTRY_2" | "ADD" | "ENTRY" | "REVERSAL_SHORT" | "REVERSAL_LONG";
  entry: number; stop: number; target: number; tp1?: number; tp2?: number; entryCandleTimestamp?: number;
  tp1HitAt?: number; tp2HitAt?: number; slToEntryAt?: number; timestamp: number; rr: number;
  status: "ACTIVE"; context?: any; sizeMultiplier?: number; version: number;
  holdAdvice?: { status: "healthy" | "warning" | "failed"; reason: string; newStop?: number; checkedAt: number };
}

export type HistoryStatus = "ACTIVE" | "TP_HIT" | "SL_HIT" | "FAILED" | "EXPIRED" | "OBSERVATION";
export interface SignalHistoryEntry {
  id: string; pair: string; direction: "LONG" | "SHORT"; type: "ENTRY_1" | "ENTRY_2" | "ADD" | "REVERSAL_SHORT" | "REVERSAL_LONG";
  regime?: string;
  entry: number; stop: number; initialStop?: number; target: number; tp1?: number; tp2?: number; tp3?: number;
  tp1HitAt?: number; tp2HitAt?: number; tp3HitAt?: number; slToEntryAt?: number; timestamp: number; rr: number;
  status: HistoryStatus; exitReason?: string; exitPrice?: number; exitTimestamp?: number; context?: any; version: number; confirmedManually?: boolean; confirmedAt?: number;
}


export async function runMigrationIfNeeded(): Promise<void> {
  // This routine migrates Supabase state INTO the legacy Redis provider. When Supabase
  // is the active KV store, running it would compact/truncate the same live rows in place.
  // Keep it completely disabled for the temporary Supabase-first configuration.
  if (process.env.CXSWITCH_KV_PROVIDER?.trim().toLowerCase() !== "layerbase") return;
  if (await redis.get<boolean>(LAYERBASE_MIGRATION_FLAG_KEY)) return;

  const lockKey = "cxswitch:migration:layerbase_v1_lock";
  const token = `migration-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  let claimed = false;
  try {
    claimed = (await redis.set(lockKey, { token, startedAt: Date.now() }, { nx: true, ex: 120 })) === "OK";
  } catch (claimError) {
    // An NX write can time out after Redis accepted it. Verify ownership before failing closed.
    const lock = await redis.get<{ token?: string }>(lockKey).catch(() => null);
    if (lock?.token === token) claimed = true;
    else throw claimError;
  }
  if (!claimed) {
    for (let attempt = 0; attempt < 24; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 250));
      if (await redis.get<boolean>(LAYERBASE_MIGRATION_FLAG_KEY)) return;
    }
    throw new Error("Layerbase state migration is already running; refusing to read uninitialised state");
  }

  try {
    if (await redis.get<boolean>(LAYERBASE_MIGRATION_FLAG_KEY)) return;
    const rawUrl = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
    const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!rawUrl || !serviceKey) throw new Error("Layerbase migration requires the existing Supabase source credentials");
    const url = rawUrl.trim().replace(/\/$/, "");
    const dashboardMatch = url.match(/supabase\.com\/dashboard\/project\/([a-z0-9]+)(?:\/|$)/i);
    const sourceUrl = dashboardMatch ? `https://${dashboardMatch[1]}.supabase.co` : url;
    const { createClient } = await import("@supabase/supabase-js");
    const source = createClient(sourceUrl, serviceKey, { auth: { autoRefreshToken: false, persistSession: false } });
    const keys = [
      ACTIVE_SIGNALS_KEY, LATEST_ALERTS_KEY,
      COOLDOWN_KEY, EXIT_ALERT_COOLDOWNS_KEY, CARD_RESETS_KEY, CRON_KEY,
      "cxswitch:v28_breakout_state", ONE_TIME_BTC_SHORT_CLEANUP_KEY,
      CLEANUP_KEY, MIGRATION_FLAG_KEY,
    ];
    const { data, error } = await source.from("cxswitch_kv")
      .select("key,value,expires_at").in("key", keys)
      .abortSignal(AbortSignal.timeout(8_000));
    if (error) throw new Error(`Source-state migration read failed: ${error.message}`);
    const rows = new Map((data ?? []).map((row: any) => [String(row.key), row]));
    const activeRow: any = rows.get(ACTIVE_SIGNALS_KEY);
    if (!activeRow || !Array.isArray(activeRow.value)) throw new Error("Migration safety check failed: source active_signals is missing or invalid");

    const active = activeRow.value.map((signal: any) => {
      const compact = { ...signal };
      delete compact.context;
      return compact;
    });
    const payloads: Array<[string, unknown, string | null]> = [
      [ACTIVE_SIGNALS_KEY, active, activeRow.expires_at ?? null],
    ];
    for (const key of [LATEST_ALERTS_KEY, COOLDOWN_KEY, EXIT_ALERT_COOLDOWNS_KEY, CARD_RESETS_KEY, CRON_KEY, "cxswitch:v28_breakout_state", ONE_TIME_BTC_SHORT_CLEANUP_KEY, CLEANUP_KEY, MIGRATION_FLAG_KEY]) {
      const row: any = rows.get(key);
      if (row) payloads.push([key, row.value, row.expires_at ?? null]);
    }

    // Preserve the valid BTC SHORT in the migrated active list; never let the
    // legacy one-time cleanup run against an empty destination marker.
    if (active.some((signal: any) => signal.pair === "BTC" && signal.direction === "SHORT") &&
        !rows.has(ONE_TIME_BTC_SHORT_CLEANUP_KEY)) {
      payloads.push([ONE_TIME_BTC_SHORT_CLEANUP_KEY, true, null]);
    }

    await Promise.all(payloads.map(async ([key, value, expiresAt]) => {
      const ttl = expiresAt ? Math.floor((new Date(expiresAt).getTime() - Date.now()) / 1000) : undefined;
      if (ttl !== undefined && ttl <= 0) return;
      const result = await redis.set(key, value, ttl ? { ex: ttl } : {});
      if (result !== "OK") throw new Error(`Migration write did not confirm for ${key}`);
    }));
    await redis.set(LAYERBASE_MIGRATION_FLAG_KEY, { completedAt: Date.now(), migratedKeys: payloads.length });
    console.log(`[STATE MIGRATION] Supabase -> Layerbase completed active=${active.length} keys=${payloads.length}; caches and expiring Telegram dedupe keys intentionally not copied`);
  } finally {
    const lock = await redis.get<{ token?: string }>(lockKey, 0).catch(() => null);
    if (lock?.token === token) await redis.del(lockKey, 0).catch(() => 0);
  }
}

export async function runPersistenceCleanup(): Promise<{expired:number;telegramPruned:number}> {
  const expired=await redis.cleanupExpired();
  const telegramPruned=await redis.prunePrefix(TELEGRAM_ALERT_KEY_PREFIX,100);
  console.log(`[STATE CLEANUP] Supabase KV expired=${expired} telegram_alerts_pruned=${telegramPruned} retention=100`);
  return {expired,telegramPruned};
}

export async function getActiveSignals(): Promise<ActiveTrade[]> {
  await runMigrationIfNeeded();
  let active = (await redis.get<ActiveTrade[]>(ACTIVE_SIGNALS_KEY)) || [];
  // Enforce reset markers on reads as well as writes. This immediately prevents
  // a stale active row from being displayed or managed if the reset endpoint
  // persisted its marker but failed before completing the active-list cleanup.
  const resets = await redis.get<Record<string, number>>(CARD_RESETS_KEY) || {};
  const resetFiltered = active.filter(signal => {
    const resetAt = Number(resets[signal.pair] || 0);
    const entryAt = Number(signal.timestamp || 0);
    const keep = !Number.isFinite(resetAt) || resetAt <= 0 || !Number.isFinite(entryAt) || entryAt > resetAt;
    if (!keep) console.log(`[STATE RESET GUARD] Removed stale active trade on read pair=${signal.pair} id=${signal.id} entryAt=${entryAt} resetAt=${resetAt}`);
    return keep;
  });
  if (resetFiltered.length !== active.length) {
    active = resetFiltered;
    await redis.set(ACTIVE_SIGNALS_KEY, active);
  }
  // One-time cleanup for the BTC short that was identified as an invalid/stale position.
  // Preserve its history for auditability, but remove it from live position state so the
  // entry engine is allowed to evaluate BTC normally again.
  if (!btcShortCleanupVerified) {
    const cleaned = await redis.get<boolean>(ONE_TIME_BTC_SHORT_CLEANUP_KEY);
    if (cleaned) btcShortCleanupVerified = true;
    if (!cleaned) {
    const bad = active.filter(t => t.pair === "BTC" && t.direction === "SHORT");
    if (bad.length) {
      active = active.filter(t => !(t.pair === "BTC" && t.direction === "SHORT"));
      await setActiveSignals(active);
      const history = await getSignalHistory();
      const badIds = new Set(bad.map(t => t.id));
      for (const h of history) {
        if (badIds.has(h.id) && h.status === "ACTIVE") {
          h.status = "FAILED";
          h.exitReason = "invalidated_bad_entry";
          h.exitTimestamp = Date.now();
        }
      }
      for (const h of history) if (badIds.has(h.id) && h.status === "FAILED")
        await archiveClosedSignalHistory(h.id,"FAILED","invalidated_bad_entry");
      const latest = await redis.get<Record<string,SignalHistoryEntry>>(LATEST_ALERTS_KEY) || {};
      if (latest.BTC && badIds.has(latest.BTC.id)) {
        latest.BTC.status = "FAILED";
        latest.BTC.exitReason = "invalidated_bad_entry";
        latest.BTC.exitTimestamp = Date.now();
        await redis.set(LATEST_ALERTS_KEY, latest);
      }
      console.log(`[STATE CLEANUP] Removed invalid BTC SHORT position(s): ${bad.map(t => t.id).join(", ")}`);
    }
      await redis.set(ONE_TIME_BTC_SHORT_CLEANUP_KEY, true);
      btcShortCleanupVerified = true;
    }
  }
  return active;
}
export async function setActiveSignals(signals: ActiveTrade[]): Promise<void> {
  // A card reset is a durable lifecycle boundary. A cron run may have loaded an
  // older active list before the reset and attempt to save it afterwards; always
  // re-read reset markers at the persistence boundary so that stale in-memory
  // positions cannot be resurrected by that overlapping writer.
  const resets = await redis.get<Record<string, number>>(CARD_RESETS_KEY) || {};
  const eligible = signals.filter(signal => {
    const resetAt = Number(resets[signal.pair] || 0);
    const entryAt = Number(signal.timestamp || 0);
    const keep = !Number.isFinite(resetAt) || resetAt <= 0 || !Number.isFinite(entryAt) || entryAt > resetAt;
    if (!keep) console.log(`[STATE RESET GUARD] Dropped stale active trade pair=${signal.pair} id=${signal.id} entryAt=${entryAt} resetAt=${resetAt}`);
    return keep;
  });
  const compact = eligible.map(signal => {
    const stored = { ...signal };
    delete stored.context;
    return stored;
  });
  const payloadBytes = new TextEncoder().encode(JSON.stringify(compact)).length;
  console.log(`[STATE] active_signals payload count=${compact.length} bytes=${payloadBytes}`);
  if (payloadBytes > 10 * 1024) console.warn(`[STATE] active_signals payload exceeds 10KB: ${payloadBytes} bytes`);
  await redis.set(ACTIVE_SIGNALS_KEY, compact);
}

// Ratchet an active position's stop in the safe direction only. Keep active state,
// signal history, and the latest-alert pointer consistent so recovery cannot restore
// an older, wider stop after a state rebuild.
export async function updateActiveSignalStop(pair:string,direction:"LONG"|"SHORT",newStop:number):Promise<boolean>{
  if(!Number.isFinite(newStop)||newStop<=0)throw new Error("Invalid trailing stop");
  const active=await getActiveSignals();
  const index=active.findIndex(trade=>trade.pair===pair&&trade.direction===direction);
  if(index<0)return false;
  const current=Number(active[index].stop);
  const tighter=direction==="LONG"?newStop>current:newStop<current;
  if(!tighter)return false;
  active[index]={...active[index],stop:newStop};
  await setActiveSignals(active);

  const history=await getSignalHistory();
  let historyChanged=false;
  for(const entry of history){
    if(entry.id===active[index].id&&entry.status==="ACTIVE"&&
      (direction==="LONG"?newStop>Number(entry.stop):newStop<Number(entry.stop))){
      entry.stop=newStop;
      historyChanged=true;
    }
  }
  if(historyChanged)await setSignalHistory(history);
  const latest=await redis.get<Record<string,SignalHistoryEntry>>(LATEST_ALERTS_KEY)||{};
  const latestEntry=latest[pair];
  if(latestEntry?.id===active[index].id&&
    (direction==="LONG"?newStop>Number(latestEntry.stop):newStop<Number(latestEntry.stop))){
    latestEntry.stop=newStop;
    latest[pair]=latestEntry;
    await redis.set(LATEST_ALERTS_KEY,latest);
  }
  console.log(`[STATE] ${pair} ${direction} persisted Chandelier stop ${current} -> ${newStop}`);
  return true;
}
export async function addActiveSignal(signal: Signal): Promise<void> {
  const active = await getActiveSignals();
  const trade: ActiveTrade = {id:signal.id,pair:signal.pair,direction:signal.direction,type:signal.type,entry:signal.entry,stop:signal.stop,target:signal.tp2 ?? 0,tp1:signal.tp1,tp2:signal.tp2,timestamp:signal.timestamp,rr:signal.rr,status:"ACTIVE",sizeMultiplier:signal.sizeMultiplier,version:signal.version};
  const idx = active.findIndex(a => a.pair === signal.pair && a.direction === signal.direction);
  if (idx >= 0) {
    const previous = { ...active[idx] };
    delete previous.context;
    active[idx] = {...previous,...trade};
  } else active.push(trade);
  await setActiveSignals(active);
  console.log(`[ACTIVE] Added ${signal.pair} ${signal.direction} ${signal.type} | TP1 ${trade.tp1 ?? "—"} | TP2 ${trade.tp2 ?? "—"}`);
}
export async function removeActiveSignal(pair:string,direction:"LONG"|"SHORT"):Promise<void>{const active=await getActiveSignals();const filtered=active.filter(a=>!(a.pair===pair&&a.direction===direction));if(filtered.length!==active.length){await setActiveSignals(filtered);console.log(`[ACTIVE] Removed ${pair} ${direction}`);}}
export async function removeActiveSignalById(id:string):Promise<void>{const active=await getActiveSignals();const filtered=active.filter(a=>a.id!==id);if(filtered.length!==active.length){await setActiveSignals(filtered);console.log(`[ACTIVE] Removed signal ${id}`);}}
export async function updateActiveTradeMilestones(id:string,price:number):Promise<ActiveTrade|undefined>{const active=await getActiveSignals();const trade=active.find(a=>a.id===id);if(!trade)return undefined;const hit=(level:number|undefined,direction:"LONG"|"SHORT")=>level!==undefined&&(direction==="LONG"?price>=level:price<=level);let changed=false;if(!trade.tp1HitAt&&hit(trade.tp1,trade.direction)){trade.tp1HitAt=Date.now();changed=true;console.log(`[MILESTONE] ${trade.pair} — TP1 reached @ ${price}`);}if(!trade.tp2HitAt&&hit(trade.tp2,trade.direction)){trade.tp2HitAt=Date.now();changed=true;console.log(`[MILESTONE] ${trade.pair} — TP2 reached @ ${price}`);}if(changed)await setActiveSignals(active);return trade;}
export async function getSignalHistory():Promise<SignalHistoryEntry[]>{
  let recent=(await redis.get<SignalHistoryEntry[]>(SIGNAL_HISTORY_KEY))||[];
  // One-time bridge from the former SQL-backed full-history store. After this
  // cache is seeded, routine reads only touch the bounded KV row.
  if(!historyCacheVerified){
    const migrated=await redis.get<boolean>(HISTORY_CACHE_MIGRATED_KEY);
    if(!recent.length&&!migrated){
      const {data,error}=await getSignalHistoryClient().from("signal_history_log")
        .select("record").order("signal_timestamp",{ascending:false}).limit(DASHBOARD_HISTORY_MAX);
      if(error)throw new Error(`Recent signal-history bootstrap failed: ${error.message}`);
      recent=(data??[]).map((row:any)=>row.record as SignalHistoryEntry).reverse();
      await redis.set(SIGNAL_HISTORY_KEY,recent);
      console.log(`[HISTORY CACHE] Bootstrapped recent records=${recent.length} from legacy SQL history`);
    }
    if(!migrated)await redis.set(HISTORY_CACHE_MIGRATED_KEY,true);
    historyCacheVerified=true;
  }
  if(!historyCleanupVerified){
    const cleaned=await redis.get<boolean>(CLEANUP_KEY);
    if(cleaned) historyCleanupVerified=true;
    else {
      await redis.del(LEGACY_1D_LOG_KEY);
      await redis.set(CLEANUP_KEY,true);
      historyCleanupVerified=true;
      console.log("[STATE CLEANUP] Recent history cached in KV; closed-trade analytics retained in trade_history");
    }
  }
  return recent.slice(-SIGNAL_HISTORY_MAX);
}
export async function getDashboardSignalHistory(recentOverride?:SignalHistoryEntry[]):Promise<SignalHistoryEntry[]>{
  const recent=recentOverride??await getSignalHistory();
  try{
    const {data,error}=await getSignalHistoryClient().from("trade_history")
      .select("id,pair,direction,type,entry,stop,initial_stop,tp1,tp2,status,reason,signal_timestamp,exit_price,record")
      .order("signal_timestamp",{ascending:false}).limit(SIGNAL_HISTORY_MAX);
    if(error)throw new Error(error.message);
    const merged=new Map<string,SignalHistoryEntry>();
    for(const entry of recent)merged.set(entry.id,entry);
    for(const row of data??[]){
      const record=(row.record&&typeof row.record==="object"?row.record:{}) as Partial<SignalHistoryEntry>;
      const archived:SignalHistoryEntry={
        ...record,
        id:String(row.id),
        pair:String(row.pair),
        direction:row.direction as "LONG"|"SHORT",
        type:row.type as SignalHistoryEntry["type"],
        entry:Number(row.entry??record.entry??0),
        stop:Number(row.stop??row.initial_stop??record.stop??0),
        target:Number(row.tp2??row.tp1??record.target??record.tp2??record.tp1??0),
        tp1:row.tp1==null?record.tp1:Number(row.tp1),
        tp2:row.tp2==null?record.tp2:Number(row.tp2),
        timestamp:Number(row.signal_timestamp??record.timestamp??0),
        rr:Number(record.rr??0),
        status:String(row.status??record.status??"EXPIRED") as HistoryStatus,
        exitReason:row.reason??record.exitReason,
        exitPrice:row.exit_price==null?record.exitPrice:Number(row.exit_price),
        version:Number(record.version??29)
      };
      if(archived.id&&archived.pair&&Number.isFinite(archived.timestamp))merged.set(archived.id,archived);
    }
    return [...merged.values()].sort((a,b)=>b.timestamp-a.timestamp).slice(0,DASHBOARD_HISTORY_MAX);
  }catch(error){
    console.warn("[HISTORY] Dashboard archive read failed; showing recent KV history only:",String(error));
    return recent.slice().sort((a,b)=>b.timestamp-a.timestamp).slice(0,SIGNAL_HISTORY_MAX);
  }
}

export async function setSignalHistory(history:SignalHistoryEntry[]):Promise<void>{
  const active=history.filter(entry=>entry.status==="ACTIVE").sort((a,b)=>b.timestamp-a.timestamp);
  const closed=history.filter(entry=>entry.status!=="ACTIVE").sort((a,b)=>b.timestamp-a.timestamp);
  const bounded=[...active.slice(0,SIGNAL_HISTORY_MAX),...closed.slice(0,Math.max(0,SIGNAL_HISTORY_MAX-active.length))]
    .sort((a,b)=>a.timestamp-b.timestamp);
  const result=await redis.set(SIGNAL_HISTORY_KEY,bounded);
  if(result!=="OK")throw new Error("Recent signal history KV write failed");
  await redis.set(HISTORY_CACHE_MIGRATED_KEY,true);
  console.log(`[STATE] recent signal_history KV records=${bounded.length}/${SIGNAL_HISTORY_MAX}`);
}

// Persistent Telegram alert idempotency. The key represents a lifecycle event
// (for ENTRY_1/ENTRY_2 this is the breakout record), not a transient signal id.
export async function claimTelegramAlert(key:string):Promise<boolean>{
  const redisKey=`${TELEGRAM_ALERT_KEY_PREFIX}${key}`;
  const result=await redis.set(redisKey,Date.now(),{nx:true,ex:TELEGRAM_ALERT_TTL_SECONDS});
  return result === "OK";
}
export async function releaseTelegramAlert(key:string):Promise<void>{
  await redis.del(`${TELEGRAM_ALERT_KEY_PREFIX}${key}`);
}

// Latest alert is separate from active position state and full history. Card resets only hide
// the latest-alert pointer for that symbol; they never delete or mutate history/positions.
export async function getCardResets():Promise<Record<string,number>>{return(await redis.get<Record<string,number>>(CARD_RESETS_KEY))||{};}
export async function reconcileSymbolCard(pair:string):Promise<{pair:string;resetAt:number;hiddenAlertId?:string;resetActiveIds:string[];activePosition:boolean}> {
  const now=Date.now();
  const resets=await getCardResets();
  const latest=await redis.get<Record<string,SignalHistoryEntry>>(LATEST_ALERTS_KEY) || {};
  const hiddenAlertId=latest[pair]?.id;

  // A manual reset is a hard return to scanning mode. It must clear every
  // live/display pointer for this symbol, even when the position was already
  // removed by exit management before the user pressed RESET / RE-SYNC.
  resets[pair]=now;
  await redis.set(CARD_RESETS_KEY,resets);

  const active=await getActiveSignals();
  const resetTrades=active.filter(x=>x.pair===pair);
  if(resetTrades.length){
    await setActiveSignals(active.filter(x=>x.pair!==pair));
  }

  // Expire any still-ACTIVE history for this pair as part of the reset. This
  // also prevents latestAlertMomentum() from resurrecting an old exit state.
  const history=await getSignalHistory();
  let historyChanged=false;
  for(const h of history){
    if(h.pair===pair&&h.status==="ACTIVE"){
      h.status="EXPIRED";
      h.exitReason="manual_symbol_reset";
      h.exitTimestamp=now;
      historyChanged=true;
    }
  }
  if(historyChanged){
    for(const h of history)if(h.pair===pair&&h.status==="EXPIRED"&&h.exitReason==="manual_symbol_reset")
      await archiveClosedSignalHistory(h.id,"EXPIRED","manual_symbol_reset");
  }

  // Clear every per-symbol entry suppressor as well as the visible trade.
  // Otherwise a manual reset can appear successful but the next scan remains
  // blocked by stale breakout, hysteresis, exhaustion, or cooldown state.
  await clearLastBreakout(pair);
  const trendlines=await getTrendlineState();
  for(const key of Object.keys(trendlines))if(key.startsWith(`${pair}:`))delete trendlines[key];
  await setTrendlineState(trendlines);
  const hysteresis=await getHysteresisState();
  delete hysteresis[pair];
  await setHysteresisState(hysteresis);
  const cooldowns=await getCooldowns();
  delete cooldowns[`${pair}_LONG`];
  delete cooldowns[`${pair}_SHORT`];
  await setCooldowns(cooldowns);
  const exitCooldowns=await getExitAlertCooldowns();
  delete exitCooldowns[pair];
  await setExitAlertCooldowns(exitCooldowns);

  // Always remove the persisted latest-alert pointer. getLatestAlerts() will
  // respect the reset timestamp and therefore will not derive this old alert
  // back from history.
  const latestAfter=await redis.get<Record<string,SignalHistoryEntry>>(LATEST_ALERTS_KEY)||{};
  delete latestAfter[pair];
  await redis.set(LATEST_ALERTS_KEY,latestAfter);

  console.log(`[CARD] ${pair} — RESET / RE-SYNC at ${new Date(now).toISOString()} | active removed=${resetTrades.length} | history expired=${historyChanged?"yes":"no"} | entry state cleared=breakout,trendline,hysteresis,exhaustion,cooldowns | latest alert hidden=${hiddenAlertId||"none"}`);
  return {pair,resetAt:now,hiddenAlertId,resetActiveIds:resetTrades.map(x=>x.id),activePosition:false};
}

export async function getLatestAlerts():Promise<Record<string,SignalHistoryEntry>>{
  await runMigrationIfNeeded();
  const latest=await redis.get<Record<string,SignalHistoryEntry>>(LATEST_ALERTS_KEY) || {};
  const resets=await getCardResets();
  const visible:Record<string,SignalHistoryEntry>={};
  for(const [pair,alert] of Object.entries(latest)) if(!resets[pair] || alert.timestamp>resets[pair]) visible[pair]=alert;
  if(Object.keys(visible).length)return visible;
  const history=await getSignalHistory();const derived:Record<string,SignalHistoryEntry>={};
  for(const h of history) if(h.status!=="OBSERVATION"&&(!resets[h.pair]||h.timestamp>resets[h.pair])&&(!derived[h.pair]||h.timestamp>derived[h.pair].timestamp)) derived[h.pair]=h;
  if(Object.keys(derived).length) await redis.set(LATEST_ALERTS_KEY,{...latest,...derived});
  return derived;
}

export async function appendStrategyActivityHistory(activity:{id:string;pair:string;direction:"LONG"|"SHORT";type:"ENTRY_2"|"ADD";price:number;timestamp:number;version:number;context?:any}):Promise<void>{
  return runSignalHistoryMutation(async()=>{
    const history=await getSignalHistory();
    if(history.some(entry=>entry.id===activity.id))return;
    if(!Number.isFinite(activity.price)||activity.price<=0)return;
    const entry:SignalHistoryEntry={
      id:activity.id,pair:activity.pair,direction:activity.direction,type:activity.type,
      entry:activity.price,stop:0,target:0,rr:0,timestamp:activity.timestamp,
      status:"OBSERVATION",version:activity.version,context:activity.context
    };
    history.push(entry);
    await setSignalHistory(history);
    console.log(`[HISTORY] Recorded ${activity.pair} ${activity.type} ${activity.direction} as non-trade observation`);
  });
}

export async function appendSignalHistory(signal:Signal):Promise<void>{return runSignalHistoryMutation(async()=>{
  const history=await getSignalHistory();
  if(history.some(entry=>entry.id===signal.id)){console.log(`[HISTORY] Signal ${signal.id} already recorded in recent KV`);return;}
  const entry:SignalHistoryEntry={id:signal.id,pair:signal.pair,direction:signal.direction,type:signal.type,entry:signal.entry,stop:signal.stop,initialStop:signal.stop,target:signal.tp2 ?? 0,tp1:signal.tp1,tp2:signal.tp2,timestamp:signal.timestamp,rr:signal.rr,status:"ACTIVE",version:signal.version,context:signal.context,regime:signal.context?.regime??(signal.context as any)?.marketIntelligence?.regime};
  history.push(entry);
  await setSignalHistory(history);
  const latest=await redis.get<Record<string,SignalHistoryEntry>>(LATEST_ALERTS_KEY)||{};
  latest[entry.pair]=entry;await redis.set(LATEST_ALERTS_KEY,latest);
  console.log(`[HISTORY] Appended ${signal.pair} ${signal.direction} ${signal.type} to bounded KV | regime=${entry.regime??"unknown"}`);
});}
const ARCHIVED_TRADE_STATUSES=new Set<HistoryStatus>(["TP_HIT","SL_HIT","EXPIRED","FAILED"]);
function tradePnlPct(entry:SignalHistoryEntry):number|null{
  if(!Number.isFinite(entry.entry)||entry.entry<=0||!Number.isFinite(entry.exitPrice))return null;
  const move=(Number(entry.exitPrice)-entry.entry)/entry.entry*100;
  return entry.direction==="LONG"?move:-move;
}
export async function archiveClosedSignalHistory(id:string,status:HistoryStatus,reason:string,exitPrice?:number):Promise<void>{
  return runSignalHistoryMutation(async()=>{
    if(!ARCHIVED_TRADE_STATUSES.has(status))throw new Error(`Cannot archive non-terminal trade status ${status}`);
    if(exitPrice!==undefined&&(!Number.isFinite(exitPrice)||exitPrice<=0))throw new Error(`Invalid exit price for archived trade ${id}`);
    const history=await getSignalHistory();
    let entry=history.find(item=>item.id===id);
    if(!entry){
      const {data:alreadyArchived,error:archiveLookupError}=await getSignalHistoryClient().from("trade_history").select("id").eq("id",id).maybeSingle();
      if(archiveLookupError)throw new Error(`Trade archive idempotency lookup failed for ${id}: ${archiveLookupError.message}`);
      if(alreadyArchived){console.log(`[TRADE ARCHIVE] ${id} already archived; treating retry as successful`);return;}
      entry=await getSignalHistoryEntry(id);
    }
    if(!entry)throw new Error(`Cannot archive trade ${id}: signal history record not found`);
    entry={...entry,status,exitReason:reason,...(exitPrice===undefined?{}:{exitPrice}),exitTimestamp:Date.now()};
    const row={
      id:entry.id,pair:entry.pair,direction:entry.direction,type:entry.type,
      entry:entry.entry,stop:entry.stop,initial_stop:entry.initialStop??entry.stop,tp1:entry.tp1??null,tp2:entry.tp2??entry.target??null,
      status,reason,signal_timestamp:entry.timestamp,exit_price:exitPrice??null,
      pnl:tradePnlPct(entry),regime:entry.regime??entry.context?.regime??null,record:entry,
    };
    const {error}=await getSignalHistoryClient().from("trade_history").upsert(row,{onConflict:"id"});
    if(error)throw new Error(`Trade archive write failed for ${id}: ${error.message}`);
    // Only evict from the hot KV cache after the idempotent SQL upsert confirms.
    await setSignalHistory(history.filter(item=>item.id!==id));
    const latest=await redis.get<Record<string,SignalHistoryEntry>>(LATEST_ALERTS_KEY)||{};
    if(latest[entry.pair]?.id===id){latest[entry.pair]=entry;await redis.set(LATEST_ALERTS_KEY,latest);}
    console.log(`[TRADE ARCHIVE] ${id} -> trade_history status=${status} pnl_pct=${row.pnl??"unknown"}; removed from recent KV`);
  });
}
export async function updateSignalHistoryStatus(id:string,status:HistoryStatus,exitReason?:string,exitPrice?:number):Promise<void>{
  if(ARCHIVED_TRADE_STATUSES.has(status)){
    return archiveClosedSignalHistory(id,status,exitReason??status,exitPrice);
  }
  return runSignalHistoryMutation(async()=>{
    const history=await getSignalHistory(),entry=history.find(item=>item.id===id);
    if(!entry){console.log(`[HISTORY] Warning: could not find recent signal ${id}`);return;}
    entry.status=status;if(exitReason)entry.exitReason=exitReason;
    if(exitPrice!==undefined)entry.exitPrice=exitPrice;
    entry.exitTimestamp=Date.now();
    await setSignalHistory(history);
    const latest=await redis.get<Record<string,SignalHistoryEntry>>(LATEST_ALERTS_KEY)||{};
    if(latest[entry.pair]?.id===id){latest[entry.pair]=entry;await redis.set(LATEST_ALERTS_KEY,latest);}
  });
}
export async function updateHistoryMilestonesBatch(updates:{id:string;price:number}[]):Promise<void>{
  if(!updates.length)return;
  const history=await getSignalHistory();
  const latest=await redis.get<Record<string,SignalHistoryEntry>>(LATEST_ALERTS_KEY)||{};
  const byId=new Map<string,number>(updates.map(x=>[x.id,x.price] as [string,number]));
  let historyChanged=false,latestChanged=false;
  for(const h of history){
    const price=byId.get(h.id);
    if(price===undefined||!Number.isFinite(price))continue;
    const hit=(level:number|undefined,direction:"LONG"|"SHORT")=>level!==undefined&&(direction==="LONG"?price>=level:price<=level);
    let changed=false;
    if(!h.tp1HitAt&&hit(h.tp1,h.direction)){h.tp1HitAt=Date.now();changed=true;}
    if(!h.tp2HitAt&&hit(h.tp2,h.direction)){h.tp2HitAt=Date.now();changed=true;}
    if(changed){
      historyChanged=true;
      if(latest[h.pair]?.id===h.id){latest[h.pair]=h;latestChanged=true;}
      console.log(`[MILESTONE] ${h.pair} — batched target milestone updated @ ${price}`);
    }
  }
  if(historyChanged)await setSignalHistory(history);
  if(latestChanged)await redis.set(LATEST_ALERTS_KEY,latest);
}
export async function updateHistoryMilestones(id:string,price:number):Promise<SignalHistoryEntry|undefined>{const history=await getSignalHistory();const h=history.find(x=>x.id===id);if(!h)return undefined;const hit=(level:number|undefined,direction:"LONG"|"SHORT")=>level!==undefined&&(direction==="LONG"?price>=level:price<=level);let changed=false;if(!h.tp1HitAt&&hit(h.tp1,h.direction)){h.tp1HitAt=Date.now();changed=true;}if(!h.tp2HitAt&&hit(h.tp2,h.direction)){h.tp2HitAt=Date.now();changed=true;}if(changed){await setSignalHistory(history);const latest=await redis.get<Record<string,SignalHistoryEntry>>(LATEST_ALERTS_KEY)||{};if(latest[h.pair]?.id===id){latest[h.pair]=h;await redis.set(LATEST_ALERTS_KEY,latest);}}return h;}
export async function updateHistoryStopMilestone(id:string,stop:number):Promise<SignalHistoryEntry|undefined>{const history=await getSignalHistory();const h=history.find(x=>x.id===id);if(!h)return undefined;const atEntry=Math.abs(stop-h.entry)<=Math.max(Math.abs(h.entry)*0.000001,0.000001);if(!h.slToEntryAt&&atEntry){h.slToEntryAt=Date.now();await setSignalHistory(history);const latest=await redis.get<Record<string,SignalHistoryEntry>>(LATEST_ALERTS_KEY)||{};if(latest[h.pair]?.id===id){latest[h.pair]=h;await redis.set(LATEST_ALERTS_KEY,latest);}console.log(`[MILESTONE] ${h.pair} — SL moved to entry @ ${stop}`);}return h;}
export async function getCooldowns():Promise<Record<string,number>>{return(await redis.get<Record<string,number>>(COOLDOWN_KEY))||{};}
export async function setCooldowns(cooldowns:Record<string,number>):Promise<void>{await redis.set(COOLDOWN_KEY,cooldowns);}
export async function getExitAlertCooldowns():Promise<Record<string,number>>{return(await redis.get<Record<string,number>>(EXIT_ALERT_COOLDOWNS_KEY))||{};}
export async function setExitAlertCooldowns(cooldowns:Record<string,number>):Promise<void>{await redis.set(EXIT_ALERT_COOLDOWNS_KEY,cooldowns);}
export async function getMarketData():Promise<any[]>{return(await redis.get<any[]>(MARKET_KEY))||[];}
// Market data is a dashboard snapshot, not the source of truth for signal calculations.
 // Bound this relatively large write so a transient Supabase/network stall cannot consume the cron budget.
export async function setMarketData(data:any[]):Promise<void>{await redis.set(MARKET_KEY,data);}
export async function getLastCronRun():Promise<number>{const data=await redis.get<{timestamp:number}>(CRON_KEY);return data?.timestamp||0;}
export async function setLastCronRun(ts:number):Promise<void>{await redis.set(CRON_KEY,{timestamp:ts});}

// Shared atomic lock prevents overlapping cron executions across Vercel instances.
export async function claimCronLock(token:string):Promise<boolean>{
  try {
    const result=await redis.set(CRON_LOCK_KEY,{token,startedAt:Date.now()},{nx:true,ex:CRON_LOCK_TTL_SECONDS});
    return result==="OK";
  } catch (claimError) {
    // A client timeout is ambiguous: Postgres may have committed the atomic NX
    // insert even though Vercel never received its response. Verify ownership
    // with a single read before failing closed; never retry the claim itself.
    const message=claimError instanceof Error?claimError.message:String(claimError);
    if(!/TimeoutError|AbortError|aborted due to timeout/i.test(message)) throw claimError;
    try {
      const lock=await redis.get<{token?:string}>(CRON_LOCK_KEY,0);
      if(lock?.token===token) {
        console.warn("[CRON LOCK] Claim response timed out, but ownership was verified by token; proceeding with the acquired lock");
        return true;
      }
      console.warn("[CRON LOCK] Claim response timed out and ownership could not be verified; refusing to evaluate signals");
    } catch (verifyError) {
      console.warn(`[CRON LOCK] Ownership verification failed after ambiguous claim timeout: ${String(verifyError)}`);
    }
    throw claimError;
  }
}
export async function releaseCronLock(token:string):Promise<void>{
  // Atomic compare-and-delete prevents an expired lock's former owner from
  // deleting a newer cron run's lock.
  await redis.compareAndDelete(CRON_LOCK_KEY,token);
}
export async function saveDashboardSnapshot(snapshot:any):Promise<void>{await redis.set(SNAPSHOT_KEY,{...snapshot,timestamp:Date.now()});}
export async function loadDashboardSnapshot():Promise<any|null>{const data=await redis.get<any>(SNAPSHOT_KEY);if(!data)return null;const age=Date.now()-(data?.timestamp||0);if(age>20*60*1000)console.warn(`[SNAPSHOT] Stale — ${Math.round(age/60000)}min old`);return data;}

export async function getLastBreakout(pair:string):Promise<import("./strategy").BreakoutRecord|undefined>{
  const state=(await redis.get<Record<string,import("./strategy").BreakoutRecord>>("cxswitch:v28_breakout_state"))||{};
  return state[pair];
}
export async function setLastBreakout(pair:string,record:import("./strategy").BreakoutRecord):Promise<void>{
  const state=(await redis.get<Record<string,import("./strategy").BreakoutRecord>>("cxswitch:v28_breakout_state"))||{};
  state[pair]=record;
  await redis.set("cxswitch:v28_breakout_state",state);
}
export async function clearLastBreakout(pair:string):Promise<void>{
  const state=(await redis.get<Record<string,import("./strategy").BreakoutRecord>>("cxswitch:v28_breakout_state"))||{};
  delete state[pair];
  await redis.set("cxswitch:v28_breakout_state",state);
}
