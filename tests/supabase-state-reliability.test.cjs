const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");

const kv = fs.readFileSync("lib/supabase-kv.ts", "utf8");
const state = fs.readFileSync("lib/state.ts", "utf8");
const cron = fs.readFileSync("app/api/cron/route.ts", "utf8");
const signals = fs.readFileSync("app/api/signals/route.ts", "utf8");
const telegram = fs.readFileSync("lib/telegram.ts", "utf8");

test("Redis REST operations use bounded timeouts, one retry, and timing logs", () => {
  assert.ok(kv.includes("const DEFAULT_QUERY_TIMEOUT_MS = 8_000"));
  assert.ok(kv.includes("const MAX_OPERATION_RETRIES = 1"));
  assert.ok(kv.includes("const RETRY_DELAY_MS = 250"));
  assert.ok(kv.includes("AbortSignal.timeout(timeoutMs)"));
  assert.ok(kv.includes("REDIS_REST_URL"));
  assert.ok(kv.includes("REDIS_REST_TOKEN"));
  assert.ok(kv.includes('method: "POST"'));
  assert.ok(kv.includes('["GET", key]'));
  assert.ok(kv.includes('args.push("NX")'));
  assert.ok(kv.includes('args.push("EX", options.ex)'));
  assert.ok(kv.includes("[KV] ${opName} provider=${provider()} took"));
  assert.ok(kv.includes("attempt=${attempt + 1} status=ok"));
  assert.ok(kv.includes("attempt=${attempt + 1} status=error"));
  assert.ok(kv.includes("options.nx ? 0 : MAX_OPERATION_RETRIES"), "NX claims must not blindly retry after ambiguous timeouts");
  assert.ok(kv.includes("const expiresAt = options.ex && options.ex > 0 ? new Date(Date.now() + options.ex * 1000).toISOString() : null"));
  assert.ok(kv.includes("expires_at: expiresAt"), "Supabase KV stores TTL as expires_at");
});

test("Layerbase cutover keeps the hot history cache bounded and bootstraps it once", () => {
  assert.ok(state.includes("LAYERBASE_MIGRATION_FLAG_KEY"));
  assert.ok(state.includes('from("cxswitch_kv")'));
  assert.ok(state.includes('.select("key,value,expires_at").in("key", keys)'));
  assert.ok(state.includes("source active_signals is missing or invalid"));
  assert.ok(state.includes("SIGNAL_HISTORY_MAX = 100"));
  assert.ok(state.includes('from("signal_history_log")'), "legacy SQL history is used only for one-time cache bootstrap");
  assert.ok(state.includes("HISTORY_CACHE_MIGRATED_KEY"));
  assert.ok(state.includes("Supabase -> Layerbase completed"));
  assert.ok(state.includes("refusing to read uninitialised state"));
  assert.ok(state.includes("cxswitch:cleanup:btc_short_20260923"));
  assert.ok(state.includes("cxswitch:exit_alert_cooldowns"));
  assert.ok(!state.includes('keys.push(TELEGRAM_ALERT_KEY_PREFIX'));
});

test("active state compacts context but preserves V29 size and entry-candle metadata", () => {
  const start=state.indexOf("export async function setActiveSignals(");
  const end=state.indexOf("// Ratchet an active position",start);
  const setter=state.slice(start,end);
  assert.ok(setter.includes("delete stored.context"));
  assert.ok(state.includes("entryCandleTimestamp?: number"));
  assert.ok(setter.includes("const stored = { ...signal }"));
  assert.ok(setter.includes("active_signals payload count="));
  assert.ok(setter.includes("new TextEncoder().encode(JSON.stringify(compact)).length"));
  assert.ok(setter.includes("redis.set(ACTIVE_SIGNALS_KEY, compact)"));
  assert.ok(!setter.includes("redis.set(ACTIVE_SIGNALS_KEY, eligible)"));
});

test("cron persists V28 management exits and reconciles active state after batching new positions", () => {
  assert.ok(cron.includes("active=mergeNewSignalsIntoActive(active,newSignals);"));
  assert.ok(cron.includes("one compact write will occur after reconciliation"));
  assert.ok(!cron.includes("await addActiveSignal(signal);"));
  assert.ok(!cron.includes("serializeActiveStateWrite"));
  assert.equal((cron.match(/await setActiveSignals\(active\);/g) || []).length, 2);
  assert.ok(cron.includes("shouldHold(toSignalLike(alert)"));
  assert.ok(cron.includes("INDICATOR_EXIT_REASONS.has(hold.reason)"));
  assert.ok(!cron.includes("chandelier_stop_update"));
  assert.ok(!cron.includes("updateActiveSignalStop(alert.pair,alert.direction,hold.newStop)"));
  assert.ok(cron.includes("active.splice(activeIndex,1)"));
});

test("cron uses a shared lock and safely reports state-store degradation", () => {
  assert.ok(state.includes("claimCronLock(token:string)"));
  assert.ok(state.includes("releaseCronLock(token:string)"));
  assert.ok(state.includes("CRON_LOCK_KEY,0"));
  assert.ok(state.includes("redis.compareAndDelete(CRON_LOCK_KEY,token)"));
  assert.ok(state.includes("Atomic compare-and-delete"));
  assert.ok(cron.includes("await claimCronLock(lockToken)"));
  assert.ok(cron.includes("await releaseCronLock(lockToken)"));
  assert.ok(cron.includes("Aborted safely because persistence is unavailable"), "background scan logs safe aborts when persistence fails");
  assert.ok(cron.includes("Distributed lock unavailable; refusing to evaluate signals without a lock"));
  assert.ok(cron.includes("if(stateDegraded){"), "degraded state prevents subsequent persistence-dependent work");
  assert.ok(cron.includes("Stage setMarketData skipped because state store is already degraded"));
  assert.ok(cron.includes("Skipped because the state store is already degraded this cycle"));
  assert.ok(cron.includes("if(/Supabase KV|TimeoutError|AbortError|KV .*failed|state store/i.test(String(e)))stateDegraded=true;"));
});

test("Telegram send is bounded and ambiguous delivery keeps the dedupe claim", () => {
  assert.ok(telegram.includes("signal:AbortSignal.timeout(6000)"));
  assert.ok(cron.includes("function isDefinitivelyRejectedBeforeDelivery(error:unknown):boolean"));
  assert.ok(cron.includes("status=ambiguous_delivery; retaining lifecycle claim to prevent a duplicate alert"));
  assert.ok(cron.includes("if(isDefinitivelyRejectedBeforeDelivery(e))"));
  assert.ok(cron.includes('const statusPrefix="Telegram sendMessage failed ("'));
  assert.ok(cron.includes('return status>=400&&status<500&&message.charAt(statusPrefix.length+3)===")"'));
  assert.ok(!cron.includes("catch(e){await releaseTelegramAlert(alertKey);"));
});

test("dashboard restores active-trade context from history rather than active KV", () => {
  assert.ok(signals.includes("const historyById=new Map(recentSignalHistory.map((h:any)=>[h.id,h]))"));
  assert.ok(signals.includes("context:s.context??historical?.context"));
  assert.ok(signals.includes("const enrichedActive=activeForDisplay.map((s:any)=>"));
});
