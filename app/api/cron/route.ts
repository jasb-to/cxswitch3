// app/api/cron/route.ts — canonical CXSwitch execution loop
import { NextResponse, after } from "next/server";
import { getCandles, getCurrentPrice, krakenPairFormat, markKrakenOhlcPairSuccess } from "@/lib/kraken";
import { generateSignal, getMarketSnapshot, shouldHold, applyNext4HOpenFill, getStochHistoryPointCount } from "@/lib/strategy";
import type { Signal } from "@/lib/strategy";
import { CXSWITCH_VERSION } from "@/lib/version";
import { getActiveSignals, setActiveSignals, getSignalHistory, appendSignalHistory, archiveClosedSignalHistory, updateHistoryMilestones, setMarketData, getLastCronRun, setLastCronRun, getExitAlertCooldowns, setExitAlertCooldowns, updateHistoryMilestonesBatch, getCardResets, getMarketData, claimTelegramAlert, releaseTelegramAlert, claimCronLock, releaseCronLock, getLastBreakout, setLastBreakout, clearLastBreakout, appendStrategyActivityHistory } from "@/lib/state";
import { sendAlert, sendManagementAlert, sendEntry2Confirmation } from "@/lib/telegram";
import { narratePairState, runJarvis, reviewFiredSignal } from "@/lib/jarvis";
import { runReadOnlyResearchObservers } from "@/lib/read-only-research";
import { fetchMacroMarketContext, buildAssetMarketContext } from "@/lib/market-intelligence";
import { appendMarketContextObservation } from "@/lib/market-context-observation-log";
import { recordProgressiveMarketAssessment } from "@/lib/progressive-market-intelligence-log";

export const dynamic="force-dynamic";
export const revalidate=0;
// Give transient market-data/API latency room without relying on the platform default.
// Kraken OHLC can require a retry across two bounded batches; allow transient upstream latency.
export const maxDuration = 60;
const PAIRS=["BTC","ETH","SOL","HYPE","DOGE","LINK","LIGHTER","VIRTUAL","ZEC","SUI","NEAR"] as const;
// All Kraken-backed pairs are live. JARVIS observes and interprets; it never gates alerts.
const PAUSED_ALERT_PAIRS=new Set<string>();
const MIN_CRON_INTERVAL_MS=2*60*1000;
// Serialize active-list read/modify/write operations within this runtime instance.
const SIGNAL_DEDUP_MS=45*60*1000;
const SIGNAL_DEDUP_ENTRY_PCT=0.004;
const VERBOSE_CRON_LOGS=process.env.CRON_VERBOSE_LOGS==="true";
const round=(n:number)=>n>=10000?Math.round(n):n>=1000?Math.round(n*10)/10:n>=100?Math.round(n*100)/100:Math.round(n*1000)/1000;

// Compact 4H market-structure context for every asset in each cron run.
// Pivots use the same confirmed two-candle swing shape as the strategy; Fib
// retracements use the high/low of the last 50 closed 4H candles.
function marketStructureLog(pair:string,candles:any[],price:number):string {
  const c=candles.filter(x=>Number.isFinite(x.high)&&Number.isFinite(x.low));
  if(c.length<10||!Number.isFinite(price)||price<=0)return `[STRUCTURE] ${pair} | insufficient 4H candles`;
  const swings:{price:number;index:number;kind:"H"|"L"}[]=[];
  for(let i=2;i<c.length-2;i++){
    if(c[i].high>c[i-1].high&&c[i].high>c[i-2].high&&c[i].high>c[i+1].high&&c[i].high>c[i+2].high)swings.push({price:c[i].high,index:i,kind:"H"});
    if(c[i].low<c[i-1].low&&c[i].low<c[i-2].low&&c[i].low<c[i+1].low&&c[i].low<c[i+2].low)swings.push({price:c[i].low,index:i,kind:"L"});
  }
  const supports=swings.filter(x=>x.kind==="L"&&x.price<price).sort((a,b)=>b.price-a.price);
  const resistances=swings.filter(x=>x.kind==="H"&&x.price>price).sort((a,b)=>a.price-b.price);
  const fmt=(level:number|undefined)=>level===undefined?"—":`${round(level)} (${round(Math.abs(price-level)/price*100)}%)`;
  const window=c.slice(-50);
  const hi=Math.max(...window.map(x=>x.high)),lo=Math.min(...window.map(x=>x.low)),range=hi-lo;
  if(!Number.isFinite(range)||range<=0)return `[STRUCTURE] ${pair} @ ${round(price)} | Pivot S ${fmt(supports[0]?.price)} / R ${fmt(resistances[0]?.price)} | Fib unavailable`;
  const fibs=[{label:"38.2",price:hi-range*0.382},{label:"50",price:hi-range*0.5},{label:"61.8",price:hi-range*0.618}]
    .map(x=>({...x,distance:Math.abs(price-x.price)/price*100}))
    .sort((a,b)=>a.distance-b.distance);
  const nearestFib=fibs.slice(0,2).map(x=>`${x.label}%=${round(x.price)} (${round(x.distance)}%)`).join(", ");
  return `[STRUCTURE] ${pair} @ ${round(price)} | Pivot S ${fmt(supports[0]?.price)} / R ${fmt(resistances[0]?.price)} | Fib50-bar range ${round(lo)}–${round(hi)} nearest ${nearestFib}`;
}
function sameRecentSignal(history:any[],s:Signal,now:number){return history.some(h=>h.pair===s.pair&&h.direction===s.direction&&h.type===s.type&&h.exitReason!=="manual_symbol_reset"&&now-h.timestamp<SIGNAL_DEDUP_MS&&Math.abs((h.entry-s.entry)/s.entry)<SIGNAL_DEDUP_ENTRY_PCT);}
function telegramAlertKey(signal:Signal,resetAt?:number):string{
  const resetSuffix=resetAt?`:reset:${resetAt}`:"";
  return `${signal.pair}:${signal.direction}:${signal.type}:${signal.id}${resetSuffix}`;
}

async function getLive4HCandle(pair:string):Promise<any>{
  const url=new URL("https://api.kraken.com/0/public/OHLC");
  url.searchParams.set("pair",krakenPairFormat(pair+"/USD"));
  url.searchParams.set("interval","240");
  const response=await fetch(url.toString(),{signal:AbortSignal.timeout(5000)});
  if(!response.ok)throw new Error(`Kraken live 4H OHLC HTTP ${response.status}`);
  const data=await response.json();
  if(data?.error?.length)throw new Error(`Kraken live 4H OHLC: ${data.error.join(", ")}`);
  const key=Object.keys(data?.result??{}).find(k=>k!=="last");
  const raw=key?data.result[key]:null;
  if(!Array.isArray(raw)||!raw.length)throw new Error("Kraken live 4H OHLC response was empty");
  const row=raw.at(-1),timestamp=Number(row[0])*1000,intervalMs=240*60*1000;
  const currentBucket=Math.floor(Date.now()/intervalMs)*intervalMs;
  if(!Number.isFinite(timestamp)||timestamp!==currentBucket)throw new Error("Kraken did not return the currently forming 4H candle");
  const candle={timestamp,open:Number(row[1]),high:Number(row[2]),low:Number(row[3]),close:Number(row[4]),volume:Number(row[6])};
  if(![candle.open,candle.high,candle.low,candle.close,candle.volume].every(Number.isFinite))throw new Error("Kraken live 4H candle contained invalid values");
  return candle;
}
const INDICATOR_EXIT_REASONS=new Set(["stoch_extreme_opposite_exit","daily_ema8_21_reversed_unprofitable","4h_ema5_13_misaligned_unprofitable_exit"]);
// Every shouldHold=false result is terminal and must be removed from active_signals before entry evaluation.
async function persistExitCooldown(pair:string,reason:string,cooldowns:Record<string,number>){if(!INDICATOR_EXIT_REASONS.has(reason))return;cooldowns[pair]=Date.now();}
function toSignalLike(t:any):Signal{return{...t,adx:t.adx??0,rsi:t.rsi??0,stochK:t.stochK??0,stochD:t.stochD??0,expectedMove:t.expectedMove??0,reason:t.reason||""} as Signal;}

function isDefinitivelyRejectedBeforeDelivery(error:unknown):boolean{
  const message=error instanceof Error?error.message:String(error);
  if(message.startsWith("Telegram alerting is not configured:")||
     
     message.startsWith("Telegram alert refused:")||
     message.startsWith("Telegram sendMessage rejected by API ("))return true;
  const statusPrefix="Telegram sendMessage failed (";
  if(!message.startsWith(statusPrefix))return false;
  const status=Number(message.slice(statusPrefix.length,statusPrefix.length+3));
  return status>=400&&status<500&&message.charAt(statusPrefix.length+3)===")";
}

function mergeNewSignalsIntoActive(current:any[],signals:Signal[]):any[]{
  const merged=current.map((trade:any)=>({...trade}));
  for(const signal of signals){
    const trade:any={id:signal.id,pair:signal.pair,direction:signal.direction,type:signal.type,entry:signal.entry,stop:signal.stop,target:signal.tp2??0,tp1:signal.tp1,tp2:signal.tp2,entryCandleTimestamp:signal.entryCandleTimestamp??signal.context?.closed4hTimestamp,timestamp:signal.timestamp,rr:signal.rr,status:"ACTIVE",sizeMultiplier:signal.sizeMultiplier,version:signal.version,context:signal.context};
    const index=merged.findIndex((item:any)=>item.pair===signal.pair&&item.direction===signal.direction);
    if(index>=0){const previous={...merged[index]};delete previous.context;merged[index]={...previous,...trade};}
    else merged.push(trade);
    console.log(`[STATE ADD] pair=${signal.pair} status=queued_for_batch id=${signal.id}`);
  }
  return merged;
}

async function observeAlertManagement(active:any[],marketData:any[],alerts:any[]):Promise<boolean>{
  let stateStoreFailed=false;
  let cooldowns:Record<string,number>={};
  let cooldownsAvailable=false,cooldownsChanged=false;
  try{cooldowns=await getExitAlertCooldowns();cooldownsAvailable=true;}
  catch(error){stateStoreFailed=true;console.error("[MANAGEMENT] Could not load exit cooldowns; continuing without cooldown context",error);}
  for(const alert of [...active]){
    try {
    const market=marketData.find((item:any)=>item?.pair===alert.pair);
    const candles=Array.isArray(market?.momentumCandles4h)?market.momentumCandles4h:[];
    // currentPrice is the Kraken ticker captured in the preflight snapshot.
    const price=Number(market?.currentPrice);
    if(!candles.length||!Number.isFinite(price)||price<=0)continue;
    const hold=shouldHold(toSignalLike(alert),candles,price,Date.now(),cooldowns[alert.pair]);
     const livePnlPct=alert.entry>0?((price-Number(alert.entry))/Number(alert.entry)*100)*(alert.direction==="LONG"?1:-1):null;alert.currentPrice=price;if(livePnlPct!==null)alert.unrealizedPnlPct=livePnlPct;alert.shouldHold=hold.shouldHold;alert.fourHDirection=hold.fourHDirection;alert.momentumAligned=hold.momentumAligned;alert.managementState=hold.managementState;alert.managementRecommendation=hold.recommendation;alert.momentumProfit=hold.profitable??(livePnlPct!==null?livePnlPct>0:null);
    if(!hold.shouldHold&&INDICATOR_EXIT_REASONS.has(hold.reason)&&cooldownsAvailable){
      persistExitCooldown(alert.pair,hold.reason,cooldowns);
      cooldownsChanged=true;
    }
    if(!hold.shouldHold){
      // Defensive lifecycle guard: a MARKET entry is already filled and cannot be missed.
      if(hold.reason==="missed_entry"&&alert.orderType!=="LIMIT"){
        console.warn(`[MANAGEMENT] ${alert.pair} ${alert.direction} ignored missed_entry for MARKET signal; retaining active position`);
        continue;
      }
      // Commit the exit to history and active state before attempting Telegram delivery.
      const exitStatus=hold.reason==="tp_hit"?"TP_HIT":hold.reason==="sl_hit"?"SL_HIT":hold.reason==="expired_ttl"||hold.reason==="missed_entry"?"EXPIRED":"FAILED";
      const exitPrice=Number(hold.exitPrice??price);
      await archiveClosedSignalHistory(alert.id,exitStatus,hold.reason,exitPrice);
      console.log(`[EXIT AUDIT] pair=${alert.pair} direction=${alert.direction} reason=${hold.reason} shouldHoldPrice=${exitPrice} historyExitPrice=${exitPrice} source=stop_or_target_level`);
      const activeIndex=active.findIndex((item:any)=>item.id===alert.id);
      if(activeIndex>=0)active.splice(activeIndex,1);
      console.log(`[ALERT STATE] ${alert.pair} ${alert.direction} — EXIT @ ${price} (${hold.reason})`);
      alerts.push({pair:alert.pair,direction:alert.direction,status:"management_exit",reason:hold.reason,price:exitPrice,exitPrice});
      const kind=hold.reason==="tp_hit"?"TARGET_HIT":hold.reason==="sl_hit"?"STOP_HIT":hold.reason==="stoch_extreme_opposite_exit"?"STOCH_EXTREME_OPPOSITE":hold.reason==="4h_ema5_13_misaligned_unprofitable_exit"?"4H_MOMENTUM_MISALIGNED":"4H_REVERSAL";
      const key=`management:${alert.id}:exit:${hold.reason}`;
      if(hold.reason!=="expired_ttl"&&hold.reason!=="missed_entry"&&await claimTelegramAlert(key))
        await sendManagementAlert({pair:alert.pair,direction:alert.direction,kind,price:exitPrice,stop:Number(alert.stop),reason:hold.reason});
    }
    } catch(error) {
      if(/Supabase KV|TimeoutError|AbortError|KV .*failed|state store/i.test(String(error)))stateStoreFailed=true;
      console.error(`[MANAGEMENT] ${alert.pair} ${alert.direction} failed; continuing other positions`,error);
    }
  }
  if(cooldownsChanged){
    try{await setExitAlertCooldowns(cooldowns);}
    catch(error){stateStoreFailed=true;console.error("[MANAGEMENT] Batched exit cooldown write failed",error);}
  }
  // Persist positions removed by V29 SIMPLE fixed stop or target.
  try{await setActiveSignals(active);}
  catch(error){stateStoreFailed=true;console.error("[MANAGEMENT] Active-position state write failed",error);}
  return stateStoreFailed;
}

async function reconcileAlertOutcomes(initialActive:any[], marketData:any[], alerts:any[]){
  let active=[...initialActive];
  for(const alert of [...active]){
    try {
    const market=marketData.find((item:any)=>item?.pair===alert.pair);
    const price=Number(market?.currentPrice);
    if(!Number.isFinite(price)||price<=0)continue;
    const candles=Array.isArray(market?.momentumCandles4h)?market.momentumCandles4h:[];
    const stop=Number(alert.stop),tp1=Number(alert.tp1),tp2=Number(alert.tp2??alert.target??alert.tp1);
    const entryCandleTimestamp=Number(alert.entryCandleTimestamp??alert.context?.closed4hTimestamp??0);
    const postEntryBars=entryCandleTimestamp>0?candles.filter((bar:any)=>bar.timestamp>entryCandleTimestamp):candles.slice(-1);
    let candleExit:"sl_hit"|"tp_hit"|null=null;
    for(const bar of postEntryBars){
      const stopTouched=alert.direction==="LONG"?bar.low<=stop:bar.high>=stop;
      const targetTouched=alert.direction==="LONG"?bar.high>=tp2:bar.low<=tp2;
      if(stopTouched){candleExit="sl_hit";break;}
      if(targetTouched){candleExit="tp_hit";break;}
    }
    const priceStopHit=alert.direction==="LONG"?price<=stop:price>=stop;
    const priceTargetHit=alert.direction==="LONG"?price>=tp2:price<=tp2;
    const stopHit=Number.isFinite(stop)&&stop>0&&(candleExit==="sl_hit"||(!candleExit&&priceStopHit));
    const targetHit=Number.isFinite(tp2)&&tp2>0&&(candleExit==="tp_hit"||(!candleExit&&priceTargetHit));
    const tp1IsSeparate=Number.isFinite(tp1)&&tp1>0&&Number.isFinite(tp2)&&tp2>0&&Math.abs(tp1-tp2)>Math.max(Math.abs(tp2)*1e-8,1e-10);
    const tp1Hit=tp1IsSeparate&&!alert.tp1HitAt&&(alert.direction==="LONG"?price>=tp1:price<=tp1);
    if(stopHit){
      const exitPrice=stop;
      await archiveClosedSignalHistory(alert.id,"SL_HIT","sl_hit",exitPrice);
      active=active.filter((item:any)=>item.id!==alert.id);
      alerts.push({pair:alert.pair,direction:alert.direction,status:"sl_hit",price:exitPrice,level:stop});
      const exitKey=`management:${alert.id}:exit:hard_stop`;
      if(await claimTelegramAlert(exitKey))await sendManagementAlert({pair:alert.pair,direction:alert.direction,kind:"STOP_HIT",price:exitPrice,stop,reason:"sl_hit"});
      console.log(`[ALERT STATE] ${alert.pair} ${alert.direction} — SL_HIT @ ${exitPrice} (SL ${stop})`);
    }else if(targetHit){
      const exitPrice=tp2;
      await archiveClosedSignalHistory(alert.id,"TP_HIT","tp_hit",exitPrice);
      active=active.filter((item:any)=>item.id!==alert.id);
      alerts.push({pair:alert.pair,direction:alert.direction,status:"tp_hit",price:exitPrice,level:tp2});
      const exitKey=`management:${alert.id}:exit:hard_target`;
      if(await claimTelegramAlert(exitKey))await sendManagementAlert({pair:alert.pair,direction:alert.direction,kind:"TARGET_HIT",price:exitPrice});
      console.log(`[ALERT STATE] ${alert.pair} ${alert.direction} — TARGET_HIT @ ${exitPrice} (target ${tp2})`);
    }else if(tp1Hit){
      // This is an advisory/manual partial close: CX Switch does not send exchange orders.
      // Persist the milestone in active state so the 50% close instruction is sent once.
      alert.tp1HitAt=Date.now();
      alerts.push({pair:alert.pair,direction:alert.direction,status:"tp1_partial_hit",price,level:tp1,closePct:50,remainingPct:50});
      const partialKey=`management:${alert.id}:tp1:partial_close`;
      if(await claimTelegramAlert(partialKey))await sendManagementAlert({pair:alert.pair,direction:alert.direction,kind:"PARTIAL_TARGET_HIT",price,reason:"tp1_3_percent_partial_close"});
      console.log(`[ALERT STATE] ${alert.pair} ${alert.direction} — TP1 reached @ ${price}; 50% partial-close instruction sent, remaining 50% tracked to TP2 ${tp2}`);
    }
    } catch(error) {
      console.error(`[RECONCILE] ${alert.pair} ${alert.direction} failed; retaining position for next run`,error);
      alerts.push({pair:alert.pair,status:"reconcile_failed",reason:String(error)});
    }
  }
  await setActiveSignals(active);
  return active;
}

export async function GET(request:Request){
 const started=Date.now(),url=new URL(request.url),secret=url.searchParams.get("secret"),auth=request.headers.get("authorization");
 if(secret!==process.env.CRON_SECRET&&auth!==`Bearer ${process.env.CRON_SECRET}`)return NextResponse.json({error:"Unauthorized"},{status:401});
 const lockToken=`${started}:${Math.random().toString(36).slice(2)}`;
 try{
   const acquired=await claimCronLock(lockToken);
   if(!acquired)return NextResponse.json({success:true,skipped:true,reason:"distributed_lock_held"});
 }catch(error){
   console.error("[CRON] Distributed lock unavailable; refusing to evaluate signals without a lock",error);
   return NextResponse.json({success:false,skipped:true,reason:"cron_lock_unavailable",error:String(error)});
 }
 after(async()=>{
   try{
 console.log(`[CRON V${CXSWITCH_VERSION} SIMPLE] Request accepted at ${new Date(started).toISOString()}`);
 const guardStarted=Date.now();
 console.log("[PERF] startup getLastCronRun started");
 const last=await getLastCronRun();
 console.log(`[PERF] startup getLastCronRun completed in ${Date.now()-guardStarted}ms`);
 if(started-last<MIN_CRON_INTERVAL_MS){console.log(`[CRON V${CXSWITCH_VERSION} SIMPLE] Guard: run skipped; previous run ${Math.round((started-last)/1000)}s ago`);return;}
 const lockStarted=Date.now();
 console.log("[PERF] startup setLastCronRun started");
 await setLastCronRun(started);
 console.log(`[PERF] startup setLastCronRun completed in ${Date.now()-lockStarted}ms`);
 // Retention cleanup is intentionally excluded from the trading path. It is
 // non-critical housekeeping and must never delay signal/position management.
 console.log("========================================");console.log(`[CRON V${CXSWITCH_VERSION} SIMPLE] Started at ${new Date(started).toISOString()}`);
 const activeReadStarted=Date.now();
 console.log("[PERF] startup getActiveSignals started");
 let active=await getActiveSignals();
 console.log(`[PERF] startup getActiveSignals completed in ${Date.now()-activeReadStarted}ms`);
 // Reconcile the persistent position store against ACTIVE history before any
 // management runs. This recovers a live position if the active-state key was
 // lost/reset while its corresponding history entry remained ACTIVE.
 const historyReadStarted=Date.now();
 console.log("[PERF] startup getSignalHistory started");
 const historyAtStart=await getSignalHistory();
 console.log(`[PERF] startup getSignalHistory completed in ${Date.now()-historyReadStarted}ms`);
 // A manual reset timestamp is the lifecycle boundary even if SQL archival
 // failed part-way through. Never recover an ACTIVE history row from before it.
 const resetMarkers=await getCardResets();
 const activeKeys=new Set(active.map((x:any)=>`${x.pair}|${x.direction}`));
 const recoverable=historyAtStart
   .filter((h:any)=>h.status==="ACTIVE"&&Number(h.timestamp)>Number(resetMarkers[h.pair]||0)&&(h.type==="ENTRY_1"||h.type==="ENTRY_2")&&Number.isFinite(Number(h.tp1))&&Number.isFinite(Number(h.tp2))&&!activeKeys.has(`${h.pair}|${h.direction}`))
   .reduce((map:any,h:any)=>{
     const key=`${h.pair}|${h.direction}`;
     if(!map.has(key)||h.timestamp>map.get(key).timestamp)map.set(key,h);
     return map;
   },new Map<string,any>());
 if(recoverable.size){   for(const h of recoverable.values()){
     active.push({...h,status:"ACTIVE",scale:h.type,});
     console.log(`[STATE] Recovered ACTIVE position from history: ${h.pair}_${h.direction}_${h.type}`);
   }
   console.log(`[STATE] Queued ${recoverable.size} recovered ACTIVE position(s) for the end-of-cycle state commit`);
 }
 // PAID has been retired. Remove any legacy active PAID state so the cron can
 // never try to manage the deleted GeckoTerminal market after the migration.
 const retiredPaid=active.filter(x=>x.pair==="PAID");
 if(retiredPaid.length){
   for(const trade of retiredPaid){
     await archiveClosedSignalHistory(trade.id,"EXPIRED","manual_symbol_reset",undefined);
   }
   active=active.filter(x=>x.pair!=="PAID");
   console.log(`[STATE] Retired PAID legacy positions=${retiredPaid.length}; removal queued for reconciliation commit`);
 }
 console.log(`[STATE] Active signals on entry: ${active.map(a=>`${a.pair}_${a.direction}_${a.type}`).join(", ")||"none"}`);
 let marketData:any[]=[],alerts:any[]=[],newSignals:Signal[]=[],stateDegraded=false;


  // The minimal strategy is stateless: no trendline or hysteresis cache is loaded.

 // Fetch one consistent candle snapshot for every pair before evaluating any entry.
 // This lets position management clear exited/expired positions before generateSignal
 // checks active_position_exists for that same pair.
 const candleByPair=new Map<string,{c1:any[];c4:any[];c15:any[];livePrice:number}>();
 // Fetch in small bounded batches. The shared Kraken request-start queue still
 // enforces the 250ms global pace and the transport caps in-flight requests at 8,
 // while batching avoids paying four request round-trips for each market serially.
 const PREFETCH_BATCH_SIZE=3;
 for(let batchStart=0;batchStart<PAIRS.length;batchStart+=PREFETCH_BATCH_SIZE){
   const batch=PAIRS.slice(batchStart,batchStart+PREFETCH_BATCH_SIZE);
   await Promise.all(batch.map(async(pair)=>{
     try{
       const results=await Promise.allSettled([
         getCandles(krakenPairFormat(pair+"/USD"),60),
         getCandles(krakenPairFormat(pair+"/USD"),240),
         getCandles(krakenPairFormat(pair+"/USD"),15),
         getCurrentPrice(krakenPairFormat(pair+"/USD"))
       ]);
       const [oneHourResult,fourHourResult,fifteenMinuteResult,tickerResult]=results;
       if(oneHourResult.status==="rejected")throw oneHourResult.reason;
       if(fourHourResult.status==="rejected")throw fourHourResult.reason;
       if(fifteenMinuteResult.status==="rejected")throw fifteenMinuteResult.reason;
       if(tickerResult.status==="rejected")throw tickerResult.reason;
       const c1=oneHourResult.value,c4=fourHourResult.value,c15=fifteenMinuteResult.value,livePrice=tickerResult.value;
       if(!c1.length||!c4.length||!c15.length||!Number.isFinite(livePrice)||livePrice<=0)throw new Error("Kraken returned incomplete candles or an invalid live ticker price");
       markKrakenOhlcPairSuccess(krakenPairFormat(pair+"/USD"));
       candleByPair.set(pair,{c1,c4,c15,livePrice});
     }catch(error){
       console.error(`[PAIR] ${pair} — candle prefetch failed; pair skipped for this run`,error);
       alerts.push({pair,status:"error",stage:"candle_prefetch",error:String(error)});
     }
   }));
 }

 const previousMarketRows=await getMarketData().catch(error=>{console.warn("[MARKET INTELLIGENCE] Previous snapshot unavailable:",String(error));return [];});
 const previousMacro=previousMarketRows.find((row:any)=>row?.marketIntelligence)?.marketIntelligence??null;
 const macroMarketContext=await fetchMacroMarketContext(previousMacro);
 console.log(`[MARKET INTELLIGENCE] ${macroMarketContext.regime} | ${macroMarketContext.summary}`);

 const preflightMarketData=PAIRS.flatMap(pair=>{
   const candles=candleByPair.get(pair);
   if(!candles?.c1.length||!candles.c4.length||!candles.c15.length)return [];
   return [{pair,currentPrice:Number(candles.livePrice),momentumCandles4h:candles.c4.slice(-220)}];
 }).filter((market:any)=>Number.isFinite(market.currentPrice)&&market.currentPrice>0);

 // Independent observation-only research: never feeds V29 active signals, alerts, or dashboard state.
 // Failure is isolated so this hook cannot gate or interrupt production strategy evaluation.
 try{
   await runReadOnlyResearchObservers({
     candlesByPair:new Map([...candleByPair.entries()].map(([pair,value])=>[pair,value.c4])),
     getNext4hOpen:async(pair:string,signalCandleTimestamp:number)=>{
       const nextTimestamp=signalCandleTimestamp+4*60*60*1000;
       const bars=candleByPair.get(pair)?.c4??[];
       const closedNext=bars.find((bar:any)=>Number(bar.timestamp)===nextTimestamp);
       if(closedNext)return{timestamp:closedNext.timestamp,open:closedNext.open};
       const live=await getLive4HCandle(pair);
       if(Number(live.timestamp)!==nextTimestamp)return null;
       return{timestamp:live.timestamp,open:live.open};
     },
     now:started
   });
 }catch(error){
   console.error("[RESEARCH] Read-only observers failed; V29 continues unchanged",error);
 }

 // Do not manage positions, evaluate entries, or write active_signals without
 // any complete market snapshot. In particular, preserve existing positions
 // (including LINK) exactly as stored when Kraken is unavailable.
 if(preflightMarketData.length===0){
   console.error("[CRON] market data unavailable, skipping signal evaluation");
   console.log(`[CRON V${CXSWITCH_VERSION} SIMPLE] Done active=${active.length} marketData=0 new=0 alerts=${alerts.length}`);
   console.log(`[PERF] Total cron duration ${Date.now()-started}ms`);
   console.log("========================================");
   return;
 }

 const preflightStarted=Date.now();
 console.log(`[PERF] Stage preflight observeAlertManagement started active=${active.length} markets=${preflightMarketData.length}`);
 try{
   if(await observeAlertManagement(active,preflightMarketData,alerts))stateDegraded=true;
   console.log(`[PERF] Stage preflight observeAlertManagement completed in ${Date.now()-preflightStarted}ms active=${active.length}`);
 }catch(error){
   stateDegraded=true;
   console.error(`[PERF] Stage preflight observeAlertManagement failed after ${Date.now()-preflightStarted}ms`,error);
   alerts.push({status:"preflight_management_failed",reason:String(error)});
 }

 await Promise.all(PAIRS.map(async (pair)=>{const pairStarted=Date.now();let stateMarket:any=undefined;let stateCandles4h:any[]=[];let stateCandles15m:any[]=[];let stateSignal:Signal|undefined=undefined;let dispatchPairSignal:Signal|undefined=undefined;let dispatchStage="signal_evaluation";let stateAddAttempted=false;let telegramClaimed=false;let telegramSendStarted=false;let claimedTelegramKey:string|undefined=undefined;try{
  const candleSet=candleByPair.get(pair);
  if(!candleSet||!candleSet.c1.length||!candleSet.c4.length||!candleSet.c15.length){
    console.log(`[PAIR] ${pair} — SKIP insufficient candles`);
    alerts.push({pair,status:"skip",reason:"insufficient_candles"});
    return;
  }
  const {c1,c4,c15}=candleSet;
  stateCandles4h=c4||[];stateCandles15m=c15||[];
  const strategyCandles4h=c4||[],strategy4hCloses=strategyCandles4h.map((c:any)=>Number(c.close));
  const iso=(value:any)=>Number.isFinite(Number(value))?new Date(Number(value)).toISOString():"none";
  const stochPoints=getStochHistoryPointCount(strategy4hCloses);
  console.log(`[CANDLE HEALTH] pair=${pair} 1h=${(c1||[]).length} 4h=${(c4||[]).length} 4hUsedForStrategy=${strategyCandles4h.length} 4hStochPoints=${stochPoints} 15m=${(c15||[]).length} oldest4h=${iso(c4?.[0]?.timestamp)} latestReturned4h=${iso(c4?.at(-1)?.timestamp)} latestUsed4h=${iso(strategyCandles4h.at(-1)?.timestamp)}${strategyCandles4h.length<33||stochPoints<2?" WARNING=insufficient_stoch_history":""}`);
  if(!c1?.length||!c4?.length||!c15?.length){console.log(`[PAIR] ${pair} — SKIP insufficient candles`);alerts.push({pair,status:"skip",reason:"insufficient_candles"});return;}

  const price=Number(candleSet.livePrice);
  console.log(marketStructureLog(pair,c4,price));
  const existing=active.find(x=>x.pair===pair);
  const historyForEntry=historyAtStart;
  // A prior ENTRY_1 is lifecycle context only while this pair still has an active position.
  // This prevents a closed trade's stale history row from permanently blocking a fresh ENTRY_1.
  const result=generateSignal(pair,c1,c4,c15,price,undefined,undefined,undefined,false,active);
  // Build the shared market snapshot before it is consumed by the dashboard, Jarvis,
  // and signal lifecycle. Prefer strategy.ts canonical market data when available.
  const snapshot:any=result.market||getMarketSnapshot(pair,c1,c4,c15);
  snapshot.currentPrice=price;
  const btcReferenceCandles=candleByPair.get("BTC")?.c4??[];
  let assetContext:any=null;
  try{
    assetContext=buildAssetMarketContext(c4,price,String(snapshot.dailyDirection||"NEUTRAL"),btcReferenceCandles,Number(snapshot.stochK4h));
    console.log(`[MARKET CONTEXT] ${pair} | ${assetContext.contextSummary}`);
  }catch(contextError){
    // Advisory calculations are isolated from signal generation and dispatch.
    console.warn(`[MARKET CONTEXT] ${pair} unavailable; V29 continues without context:`,String(contextError));
  }
  snapshot.marketIntelligence=macroMarketContext;
  const trendlinePrice=Number(snapshot.trendlinePrice);
  const liveTrendlineDistancePct=Number.isFinite(trendlinePrice)&&trendlinePrice>0?Math.abs(price-trendlinePrice)/trendlinePrice*100:null;
  snapshot.trendlineDistancePct=liveTrendlineDistancePct;
  snapshot.distToTrendline=liveTrendlineDistancePct;
  snapshot.trendlineDistancePrice=price;
  const progressiveContext={...(assetContext??{}),trendlineDistancePct:liveTrendlineDistancePct,dailyDirection:snapshot.dailyDirection,currentPrice:price,latestCandleTimestamp:c4.at(-1)?.timestamp??null};
  snapshot.marketContext=progressiveContext;
  snapshot.momentumCandles4h=c4.slice(-220);
  stateMarket=snapshot;
  const canonicalDailyDirection=String(snapshot.dailyDirection||"NEUTRAL");

  const dbg=result.debug||[];
  const activeSuppression=dbg.find((x:string)=>x.startsWith("[SUPPRESSED]")&&x.includes("active_position_exists"));
  if(activeSuppression)console.log(`[PAIR] ${pair} ${activeSuppression}`);
  const regimeDebug=dbg.find(x=>x.startsWith("[REGIME]"));
  if(regimeDebug)console.log(`[PAIR] ${pair} — ${regimeDebug}`);
  const triggerDebug=dbg.find(x=>x.startsWith("[TRIGGER]"));
  if(triggerDebug)console.log(`[PAIR] ${pair} — ${triggerDebug}`);
  const gateDebug=dbg.find(x=>x.startsWith("[GATES]"));
  if(gateDebug)console.log(`[GATES] ${pair} — ${gateDebug.slice(8)}`);
  if(VERBOSE_CRON_LOGS)dbg.filter(x=>x.startsWith("[SWINGS]")||x.startsWith("[TL]")||x.startsWith("[TL POINTS]")).forEach(x=>console.log(x));
  if(VERBOSE_CRON_LOGS)dbg.forEach(x=>console.log(`[PAIR] ${pair} — ${x}`));
  marketData.push(snapshot);
  // ENTRY_2 and ADD are setup-context observations, never positions. ENTRY_2 may send a same-direction stay confirmation; ADD remains Telegram-silent.
  // Deduplicate by the closed 4H candle so repeated cron scans do not inflate history.
  const activityBarTimestamp=Number(c4.at(-1)?.timestamp??0);
  for(const activityLine of Array.isArray(snapshot.strategyActivity)?snapshot.strategyActivity:[]){
    const activityMatch=/^(ENTRY_2|ADD)\s+(LONG|SHORT)\b/.exec(String(activityLine));
    if(!activityMatch||!Number.isFinite(activityBarTimestamp)||activityBarTimestamp<=0)continue;
    try{
      await appendStrategyActivityHistory({
        id:`${pair}_${activityMatch[1]}_${activityMatch[2]}_${activityBarTimestamp}`,
        pair,
        direction:activityMatch[2] as "LONG"|"SHORT",
        type:activityMatch[1] as "ENTRY_2"|"ADD",
        price,
        timestamp:started,
        version:CXSWITCH_VERSION,
        context:{closed4hTimestamp:activityBarTimestamp,description:String(activityLine)}
      });
    }catch(activityHistoryError){
      console.warn(`[HISTORY] ${pair} ${activityMatch[1]} observation could not be stored; V29 continues:`,String(activityHistoryError));
    }
    // ENTRY_2 confirms an already-active same-direction position; it never opens, resizes, or adds.
    // ADD remains observation-only and must never send a Telegram alert.
    if(activityMatch[1]==="ENTRY_2"){
      const openPosition=active.find((item:any)=>item.pair===pair&&item.direction===activityMatch[2]&&item.status==="ACTIVE");
      if(openPosition){
        const entry2AlertKey=pair+":"+activityMatch[2]+":ENTRY_2:"+activityBarTimestamp+":"+openPosition.id;
        try{
          const claimed=await claimTelegramAlert(entry2AlertKey);
          if(claimed){
            try{
              const delivery=await sendEntry2Confirmation({pair,direction:activityMatch[2] as "LONG"|"SHORT",entryPrice:Number(openPosition.entry),confirmationPrice:price});
              alerts.push({pair,direction:activityMatch[2],type:"ENTRY_2",status:"stay_confirmation_sent",telegramMessageId:delivery.messageId});
              console.log("[TELEGRAM] "+pair+" "+activityMatch[2]+" ENTRY_2 stay confirmation sent; active entry remains "+openPosition.entry);
            }catch(deliveryError){
              if(isDefinitivelyRejectedBeforeDelivery(deliveryError)){
                try{await releaseTelegramAlert(entry2AlertKey);}catch(releaseError){console.error("[TELEGRAM] "+pair+" ENTRY_2 rejected delivery claim could not be released:",String(releaseError));}
              }else{
                console.error("[TELEGRAM] "+pair+" ENTRY_2 delivery ambiguous; retaining deduplication claim:",String(deliveryError));
              }
              alerts.push({pair,direction:activityMatch[2],type:"ENTRY_2",status:"stay_confirmation_failed",reason:String(deliveryError)});
            }
          }else{
            console.log("[TELEGRAM] "+pair+" "+activityMatch[2]+" ENTRY_2 confirmation already sent for closed 4H candle "+activityBarTimestamp);
          }
        }catch(claimError){
          console.error("[TELEGRAM] "+pair+" ENTRY_2 confirmation claim failed:",String(claimError));
          alerts.push({pair,direction:activityMatch[2],type:"ENTRY_2",status:"stay_confirmation_claim_failed",reason:String(claimError)});
        }
      }else{
        console.log("[TELEGRAM] "+pair+" ENTRY_2 observation has no same-direction active position; no stay confirmation sent");
      }
    }
  }
  let signal=result.signal;
  let fillSuppressionStatus:string|null=null;
  // The research replay enters at the next 4H candle open. Reprice the alert
  // from Kraken's currently forming 4H candle before Jarvis/Telegram review.
  if(signal){
    const candidateSignal=signal;
    try{
      const nextCandle=await getLive4HCandle(pair);
      applyNext4HOpenFill(candidateSignal,c4,nextCandle.open);
      const alreadyTouched=candidateSignal.direction==="LONG"
        ? nextCandle.low<=candidateSignal.stop||nextCandle.high>=candidateSignal.tp2
        : nextCandle.high>=candidateSignal.stop||nextCandle.low<=candidateSignal.tp2;
      if(alreadyTouched){
        fillSuppressionStatus="next_4h_candle_already_touched_stop_or_target";
        console.log(`[SIGNAL SUPPRESSED] ${pair} next 4H candle already touched the V29 SIMPLE stop/target before alert dispatch`);
        alerts.push({pair,direction:candidateSignal.direction,type:candidateSignal.type,status:fillSuppressionStatus});
        signal=undefined;
      }else{
        console.log(`[ENTRY FILL] ${pair} ${candidateSignal.direction} filled at next 4H open ${candidateSignal.entry}`);
      }
    }catch(fillError){
      fillSuppressionStatus="next_4h_open_unavailable";
      console.error(`[SIGNAL SUPPRESSED] ${pair} could not verify next 4H open fill: ${String(fillError)}`);
      alerts.push({pair,direction:candidateSignal.direction,type:candidateSignal.type,status:fillSuppressionStatus,reason:String(fillError)});
      signal=undefined;
    }
  }
  dispatchPairSignal=signal;
  // Append-only sidecar record for every successfully evaluated market on this cron scan.
  // Failures are isolated: observation persistence can never gate V29 or Telegram delivery.
  let progressiveAssessment:any=null;
  try{
    progressiveAssessment=await recordProgressiveMarketAssessment({
      symbol:pair,
      observedAt:new Date(started).toISOString(),
      assetContext:progressiveContext,
      macroContext:macroMarketContext
    });
    console.log(`[PROGRESSIVE INTELLIGENCE] ${pair} ${progressiveAssessment.direction} ${progressiveAssessment.stage} bull=${progressiveAssessment.bullishScore} bear=${progressiveAssessment.bearishScore}`);
  }catch(progressiveError){
    console.warn(`[PROGRESSIVE INTELLIGENCE] ${pair} assessment failed; V29 continues unchanged:`,String(progressiveError));
  }
  try{
    await appendMarketContextObservation({
      runId:String(started),
      symbol:pair,
      observedAt:new Date(started).toISOString(),
      price,
      marketRegime:macroMarketContext.regime,
      signalDirection:signal?.direction??null,
      signalType:signal?.type??null,
      signalEntry:signal?.entry??null,
      signalStop:signal?.stop??null,
      signalTarget:signal?.tp2??null,
      macroContext:macroMarketContext,
      assetContext:{...progressiveContext,progressiveAssessment}
    });
  }catch(observationError){
    console.warn(`[MARKET INTELLIGENCE] ${pair} observation write failed; V29 continues unchanged:`,String(observationError));
  }
  if(signal){snapshot.strategyStatus=`FIRED — ${signal.type} ${signal.direction}`;console.log(`[SIGNAL DECISION] ${pair} status=fired type=${signal.type} direction=${signal.direction} id=${signal.id}`);}
  else {const blocked=dbg.find((x:string)=>x.startsWith("[SIGNAL BLOCKED]"))||dbg.find((x:string)=>x.startsWith("[WAIT]"))||gateDebug;snapshot.strategyStatus=fillSuppressionStatus?`WAIT — ${fillSuppressionStatus}`:blocked?`WAIT — ${blocked.replace(/^\[[^\]]+\]\s*/, "")}`:"WAIT — no Signal object returned";console.log(`[SIGNAL DECISION] ${pair} status=not_fired reason=${snapshot.strategyStatus}`);console.log(`[ALERT DISPATCH] pair=${pair} direction=${snapshot.alignedDirection||"NONE"} status=suppressed reason=no_signal_object detail=${snapshot.strategyStatus}`);console.log(`[STATE ADD] pair=${pair} status=skipped reason=no_signal_object detail=${snapshot.strategyStatus}`);}
  if(!signal){
    if(!existing){
      const normalizeSide=(value:any):"LONG"|"SHORT"|null=>{const side=String(value??"").toUpperCase();return side==="BULL"||side==="BULLISH"||side==="LONG"?"LONG":side==="BEAR"||side==="BEARISH"||side==="SHORT"?"SHORT":null;};
      const dailySide=normalizeSide(snapshot.dailyDirection);
      // Daily EMA8/21 is the macro direction; 4H EMA5/13 is trade-management context.
      const conflict=!dailySide;
      let waitReason=conflict?"daily EMA8/21 unavailable":"setup incomplete";
      if(!conflict&&gateDebug){
        try{
          const gateState=JSON.parse(gateDebug.slice(8));
          const missing=Array.isArray(gateState.missing)?gateState.missing.filter((x:string)=>x!=="direction"):[];
          if(missing.length)waitReason=`need ${missing.join(", ")}`;
        }catch{}
      }
    }
    return;
  }
  console.log(`[SIGNAL] ${pair} — ${signal.type} ${signal.direction} @ ${signal.entry} | SL ${signal.stop} | TP ${signal.tp2} | RR ${signal.rr}`);
   if(existing){console.log(`[ALERT DISPATCH] pair=${pair} type=${signal.type} status=suppressed reason=active_position_exists`);return;}
   const history=historyAtStart;
   if(PAUSED_ALERT_PAIRS.has(pair)){console.log(`[PAIR] ${pair} — ${signal.type} paused; signal suppressed`);console.log(`[ALERT DISPATCH] pair=${pair} direction=${signal.direction} status=suppressed reason=pair_paused`);console.log(`[STATE ADD] pair=${pair} status=skipped reason=pair_paused`);alerts.push({pair,direction:signal.direction,type:signal.type,status:"paused"});return;}

  if(signal.type!=="ENTRY_1"){
    const activityLine=`[ACTIVITY] ${pair} | ${signal.type} ${signal.direction} — internal setup only; no Telegram or trade alert`;
    console.log(activityLine);
    snapshot.strategyActivity=[...(Array.isArray(snapshot.strategyActivity)?snapshot.strategyActivity:[]),activityLine.replace(`[ACTIVITY] ${pair} | `,"")];
    return;
  }
  dispatchStage="claim_telegram_alert";
  const cardResets=await getCardResets();
  const alertKey=telegramAlertKey(signal,cardResets[pair]);
  const claimed=await claimTelegramAlert(alertKey);
  if(!claimed){console.log(`[PAIR] ${pair} — ${signal.type} blocked: lifecycle alert already claimed (${alertKey})`);console.log(`[ALERT DISPATCH] pair=${pair} direction=${signal.direction} status=suppressed reason=lifecycle_alert_already_claimed key=${alertKey}`);console.log(`[STATE ADD] pair=${pair} status=skipped reason=lifecycle_alert_already_claimed`);alerts.push({pair,direction:signal.direction,type:signal.type,status:"telegram_deduped_blocked"});return;}
  telegramClaimed=true;claimedTelegramKey=alertKey;
  dispatchStage="jarvis_review";
  let jarvisReview:any=null;
  try{jarvisReview=await reviewFiredSignal(signal,snapshot);}
  catch(reviewError){console.warn(`[JARVIS] ${pair} advisory review unavailable; V29 alert continues:`,String(reviewError));}
  // Advisory snapshots are attached for forward evaluation and display only.
  // Neither JARVIS nor market context is permitted to veto, delay, resize, or alter V29.
  (signal as any).context={
    ...((signal as any).context??{}),
    marketIntelligence:macroMarketContext,
    marketContext:assetContext
  };
  console.log(`[MARKET CONTEXT] ${pair} attached to signal history; observational only`);
  // No live-momentum veto: V29 remains the sole authority for entry decisions.
  dispatchStage="telegram_send";telegramSendStarted=true;
  try{
    
    const telegramDelivery=await sendAlert({symbol:signal.pair,state:"ENTRY",price:signal.entry,bias:signal.direction,stopLoss:signal.stop,takeProfit:signal.tp2,takeProfit1:signal.tp1,takeProfit2:signal.tp2,rr:signal.rr,expectedMove:signal.expectedMove,signalClass:signal.signalClass,sizeMultiplier:signal.sizeMultiplier,context:signal.context,adx:signal.adx,rsi:signal.rsi,stochK:signal.stochK,stochD:signal.stochD,reason:signal.reason,updatedAt:new Date(signal.timestamp).toISOString(),signalType:signal.type,signalEmoji:"📊",jarvis:jarvisReview,marketIntelligence:macroMarketContext,marketContext:assetContext});
    alerts.push({pair,direction:signal.direction,type:signal.type,status:"sent",telegramMessageId:telegramDelivery.messageId});
    newSignals.push(signal);
    console.log(`[ALERT] ${pair} — ${signal.type} sent @ ${signal.entry} | SL ${signal.stop} | TP ${signal.tp2}`);
    console.log(`[ALERT DISPATCH] pair=${pair} type=${signal.type} status=sent reason=telegram_api_accepted`);
  }catch(e){
    if(isDefinitivelyRejectedBeforeDelivery(e)){
      try{await releaseTelegramAlert(alertKey);telegramClaimed=false;}
      catch(releaseError){console.error(`[ALERT DISPATCH] pair=${pair} could not release rejected-delivery claim: ${String(releaseError)}`);}
    }else{
      // Telegram may have accepted the message even though the client never received
      // a response. Keep the claim until its TTL expires rather than risk a duplicate.
      console.error(`[ALERT DISPATCH] pair=${pair} status=ambiguous_delivery; retaining lifecycle claim to prevent a duplicate alert`);
    }
    console.error(`[ALERT DISPATCH] pair=${pair} direction=${signal.direction} status=failed reason=${String(e)}`);
    alerts.push({pair,direction:signal.direction,type:signal.type,status:"alert_failed",reason:String(e)});
    throw e;
  }
  stateSignal=signal;
  dispatchStage="signal_history_append";
  try{await appendSignalHistory(signal);console.log(`[STATE ADD] pair=${pair} status=history_appended id=${signal.id}`);}catch(e){stateDegraded=true;console.error(`[STATE ADD] pair=${pair} status=failed reason=history_append_error error=${String(e)}`);alerts.push({pair,direction:signal.direction,type:signal.type,status:"history_append_failed",reason:String(e)});}
  dispatchStage="active_state_add";stateAddAttempted=true;
  console.log(`[STATE ADD] pair=${pair} status=queued_for_batch id=${signal.id}`);
  dispatchStage="complete";
 } catch(e){
    if(telegramClaimed&&!telegramSendStarted&&claimedTelegramKey){
      try{await releaseTelegramAlert(claimedTelegramKey);telegramClaimed=false;console.warn(`[ALERT DISPATCH] pair=${pair} released lifecycle claim after pre-send failure at stage=${dispatchStage}`);}
      catch(releaseError){console.error(`[ALERT DISPATCH] pair=${pair} could not release pre-send lifecycle claim: ${String(releaseError)}`);}
    }
    if(/Supabase KV|TimeoutError|AbortError|KV .*failed|state store/i.test(String(e)))stateDegraded=true;
    console.error(`[PAIR] ${pair} — ERROR at stage=${dispatchStage}`,e);
    if(dispatchPairSignal){if(dispatchStage!=="telegram_send"&&dispatchStage!=="signal_history_append"&&dispatchStage!=="active_state_add"&&dispatchStage!=="complete")console.error(`[ALERT DISPATCH] pair=${pair} direction=${dispatchPairSignal.direction} status=failed reason=exception_at_${dispatchStage}: ${String(e)}`);if(!stateAddAttempted)console.error(`[STATE ADD] pair=${pair} status=skipped reason=exception_before_state_add stage=${dispatchStage}`);}
    alerts.push({pair,status:"error",stage:dispatchStage,error:String(e)});
  } finally {
    const jarvisState=narratePairState(pair,stateMarket,stateCandles4h,stateSignal,stateCandles15m);
    if(stateMarket)stateMarket.jarvisState=jarvisState;
    if(VERBOSE_CRON_LOGS)console.log(jarvisState);
    console.log(`[PERF] ${pair} processed in ${Date.now()-pairStarted}ms`);
  }
 }));
  // No trendline or hysteresis state is persisted by the minimal strategy.
 if(newSignals.length){
   active=mergeNewSignalsIntoActive(active,newSignals);
   console.log(`[STATE ADD] Batched ${newSignals.length} new signal(s) into active state; one compact write will occur after reconciliation`);
 }
 const milestoneStarted=Date.now();
 console.log(`[PERF] Stage updateHistoryMilestonesBatch started active=${active.length}`);
 try{
   await updateHistoryMilestonesBatch(active.map((item:any)=>({id:String(item.id),price:Number(marketData.find((m:any)=>m?.pair===item.pair)?.currentPrice??marketData.find((m:any)=>m?.pair===item.pair)?.price)})).filter((item:any)=>Number.isFinite(item.price)&&item.price>0));
   console.log(`[PERF] Stage updateHistoryMilestonesBatch completed in ${Date.now()-milestoneStarted}ms`);
 }catch(error){
   stateDegraded=true;
   console.error(`[PERF] Stage updateHistoryMilestonesBatch failed after ${Date.now()-milestoneStarted}ms`,error);
   alerts.push({status:"milestone_batch_failed",reason:String(error)});
 }
 // Position management already ran in the preflight stage, before generateSignal.
 const reconcileStarted=Date.now();
 console.log(`[PERF] Stage reconcileAlertOutcomes started`);
 try {
   active=await reconcileAlertOutcomes(active,marketData,alerts);
   console.log(`[PERF] Stage reconcileAlertOutcomes completed in ${Date.now()-reconcileStarted}ms`);
 } catch(error) {
   stateDegraded=true;
   console.error(`[PERF] Stage reconcileAlertOutcomes failed after ${Date.now()-reconcileStarted}ms`,error);
   alerts.push({status:"reconcile_stage_failed",reason:String(error)});
 }
 if(stateDegraded){
   console.warn("[PERF] Stage setMarketData skipped because state store is already degraded");
 }else{
   const marketPersistStarted=Date.now();
   console.log(`[PERF] Stage setMarketData started rows=${marketData.length}`);
   try{
     await setMarketData(marketData);
     console.log(`[PERF] Stage setMarketData completed in ${Date.now()-marketPersistStarted}ms`);
   }catch(error){
     stateDegraded=true;
     console.error(`[PERF] Stage setMarketData failed after ${Date.now()-marketPersistStarted}ms; continuing with in-memory market data (dashboard snapshot may be stale)`,error);
     alerts.push({status:"market_data_persist_failed",reason:"dashboard_snapshot_write_failed"});
   }
 }
 // Jarvis is advisory only; skip optional KV reads once persistence has failed.
 if(stateDegraded){
   console.warn("[JARVIS] Skipped because the state store is already degraded this cycle");
 }else{
   const jarvisStarted=Date.now();
   console.log(`[PERF] Stage JARVIS started`);
   try{
     const jarvis=await runJarvis(marketData,await getActiveSignals());
     console.log(`[JARVIS] Setups ${jarvis.portfolioState} | ${jarvis.whatChanged}`);
     console.log(`[PERF] Stage JARVIS completed in ${Date.now()-jarvisStarted}ms`);
   }catch(error){
     if(/Supabase KV|TimeoutError|AbortError|KV .*failed|state store/i.test(String(error)))stateDegraded=true;
     console.error(`[JARVIS] State refresh failed after ${Date.now()-jarvisStarted}ms; existing strategy continues unchanged`,error);
   }
 }
 let finalActive=active;
 if(!stateDegraded){
   try{finalActive=await getActiveSignals();}
   catch(error){stateDegraded=true;console.error("[STATE] Final active-state read failed; using in-memory positions for this response only",error);alerts.push({status:"final_active_state_read_failed",reason:"active_state_unavailable"});}
 }else{
   console.warn("[STATE] Skipped final active-state read because persistence already degraded; using in-memory state for this response");
 }
 const entryAlertsSent=alerts.filter((x:any)=>x.status==="sent").length;
 console.log(`[CRON V${CXSWITCH_VERSION} SIMPLE] Done active=${finalActive.length} marketData=${marketData.length} new=${newSignals.length} alerts=${entryAlertsSent} alertOutcomes=${alerts.length}`);
 console.log(`[PERF] Total cron duration ${Date.now()-started}ms`);
 console.log("========================================");
 return;
 }catch(error){
   const message=String(error);
   const stateUnavailable=/Supabase KV|TimeoutError|AbortError|KV .*failed|state store/i.test(message);
   console.error(`[CRON] ${stateUnavailable?"Aborted safely because persistence is unavailable":"Execution failed"}: ${message}`,error);
   return;
 }finally{
   try{await releaseCronLock(lockToken);}
   catch(error){console.error("[CRON] Could not release distributed lock; TTL will clear it",error);}
 }
   });
 return NextResponse.json({success:true,accepted:true,runId:String(started)});
}