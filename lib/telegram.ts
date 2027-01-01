// lib/telegram.ts — canonical CXSwitch alerts
import { CXSWITCH_VERSION } from "./version";

function formatPrice(value:any):string{
  if(value===undefined||value===null||value==="-")return "-";
  const n=Number(value);
  if(!Number.isFinite(n))return String(value);
  if(n>1000)return n.toFixed(2);
  if(n>1)return n.toFixed(3);
  if(n>0.1)return n.toFixed(4);
  return n.toFixed(6);
}

export async function sendAlert(signal:any){
  const token=process.env.TELEGRAM_BOT_TOKEN,chatId=process.env.TELEGRAM_CHAT_ID;
  if(!token||!chatId)throw new Error("Telegram alerting is not configured: TELEGRAM_BOT_TOKEN/TELEGRAM_CHAT_ID missing");

  const type=signal.signalType||signal.state;
  if(type!=="ENTRY_1") throw new Error("Only ENTRY_1 alerts are permitted: "+String(type));

  const emoji=signal.signalEmoji||"📊";
  const dir=signal.bias==="LONG"?"📈":"📉";
  const entry=Number(signal.price??signal.entry);
  const rawTp1=Number(signal.takeProfit1??signal.tp1);
  const rawTp2=Number(signal.takeProfit2??signal.tp2);
  const singleTarget=Number.isFinite(rawTp1)&&Number.isFinite(rawTp2)&&rawTp1===rawTp2;
  const tp1=rawTp1;
  const tp2=rawTp2;
  const stop=Number(signal.stopLoss??signal.stop);
  const sizeMultiplier=Number(signal.sizeMultiplier);
  const sizeText=Number.isFinite(sizeMultiplier)?`${Math.round(sizeMultiplier*100)}%`:"—";

  const jarvis=signal.jarvis;
  const strategyReason=typeof signal.reason==="string"?signal.reason.trim():"";
  const reasonText=strategyReason ? "Reason: "+strategyReason : "";
  const macro=signal.marketIntelligence;
  const context=signal.marketContext;
  const showNumber=(value:any,digits=2)=>typeof value==="number"&&Number.isFinite(value)?value.toFixed(digits):"—";
  const showPct=(value:any)=>typeof value==="number"&&Number.isFinite(value)?(value>=0?"+":"")+value.toFixed(2)+"%":"—";
  const macroLine=macro? "MARKET CONTEXT · ADVISORY ONLY: "+String(macro.regime||"UNAVAILABLE")+
    " | BTC.D "+showNumber(macro.btcDominance)+"% (scan Δ "+showPct(macro.btcDominanceChangeSincePreviousScanPct)+")"+
    " | USDT.D "+showNumber(macro.usdtDominance)+"% (scan Δ "+showPct(macro.usdtDominanceChangeSincePreviousScanPct)+")"+
    " | market cap 24h "+showPct(macro.marketCapChange24hPct):"";
  const sweep=context?.sweptPreviousLowAndReclaimed?"20-bar low swept/reclaimed":
    context?.sweptPreviousHighAndRejected?"20-bar high swept/rejected":"no 20-bar sweep";
  const assetLine=context?"PRICE ACTION · BTC 4H "+showPct(context.btcFourHourMomentumPct)+
    " | token 4H "+showPct(context.fourHourMomentumPct)+
    " | rel vol "+(typeof context.relativeVolume4h==="number"?showNumber(context.relativeVolume4h)+"x":"—")+
    " | "+String(context.latestCandleDirection||"UNAVAILABLE")+" candle, close "+showNumber(context.latestCandleCloseLocationPct,0)+"% of range"+
    " | prev "+String(context.previousCandleDirection||"UNAVAILABLE")+" close "+showNumber(context.previousCandleCloseLocationPct,0)+"%"+
    " | close Δ "+showPct(context.latestCandleCloseChangePct)+
    " | BTC structure "+(context.btcLowerHighsLowerLows?"lower highs/lower lows":"no confirmed LH/LL sequence")+" | "+sweep:"";
  const lines=[
    `${emoji} CX SWITCH V${CXSWITCH_VERSION} SIMPLE — ${type}`,
    ...(signal.testOnly===true?["🧪 TEST ONLY — NOT A TRADING SIGNAL",""]:[]),
    `${dir} ${signal.symbol} — ${signal.bias}`,
    `Entry: ${formatPrice(entry)} · MARKET`,
    `SL: ${formatPrice(stop)}`,
    singleTarget?`TP: ${formatPrice(tp1)}`:`TP1: ${formatPrice(tp1)}`,
    ...(singleTarget?[]:[`TP2: ${formatPrice(tp2)}`]),
    `Size: ${sizeText}`,
    jarvis?.verdict ? `JARVIS: ${jarvis.verdict}` : "",
    macroLine,
    assetLine,
    reasonText
  ].filter(Boolean).join("\n");

  // V29 SIMPLE mirrors its single executable target into tp1 and tp2 for compatibility; display it once.

  const response=await fetch(`https://api.telegram.org/bot${token}/sendMessage`,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({chat_id:chatId,text:lines}),signal:AbortSignal.timeout(6000)});
  const body=await response.text().catch(()=>"");
  let payload:any=null;
  try{payload=JSON.parse(body);}catch{}
  if(!response.ok){
    throw new Error(`Telegram sendMessage failed (${response.status}): ${body.slice(0,300)}`);
  }
  if(!payload||typeof payload!=="object"){
    throw new Error("Telegram sendMessage returned invalid JSON; delivery status ambiguous");
  }
  if(payload.ok!==true){
    throw new Error(`Telegram sendMessage rejected by API (${response.status}): ${String(payload.description||"ok=false").slice(0,300)}`);
  }
  const messageId=Number(payload.result?.message_id);
  if(!Number.isSafeInteger(messageId)||messageId<=0){
    throw new Error("Telegram sendMessage response missing message_id; delivery status ambiguous");
  }
  console.log(`[TELEGRAM] accepted type=${type} message_id=${messageId}`);
  return {messageId};
}

export async function sendEntry2Confirmation(update:{
  pair:string;
  direction:"LONG"|"SHORT";
  entryPrice:number;
  confirmationPrice:number;
}){
  const token=process.env.TELEGRAM_BOT_TOKEN,chatId=process.env.TELEGRAM_CHAT_ID;
  if(!token||!chatId)throw new Error("Telegram alerting is not configured: TELEGRAM_BOT_TOKEN/TELEGRAM_CHAT_ID missing");
  if(!Number.isFinite(update.entryPrice)||update.entryPrice<=0||!Number.isFinite(update.confirmationPrice)||update.confirmationPrice<=0)
    throw new Error("ENTRY_2 confirmation refused: invalid position or confirmation price");
  const dir=update.direction==="LONG"?"📈":"📉";
  const text=[
    "🟢 CX SWITCH V"+CXSWITCH_VERSION+" — STAY IN TRADE",
    "",
    dir+" "+update.pair+" — "+update.direction,
    "Original entry: "+formatPrice(update.entryPrice),
    "Confirmation price: "+formatPrice(update.confirmationPrice),
    "",
    "ENTRY_2 confirmation: the existing position remains active.",
    "No new entry and no add-on order. Continue managing the original position under V29."
  ].join("\\n");
  const response=await fetch("https://api.telegram.org/bot"+token+"/sendMessage",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({chat_id:chatId,text}),signal:AbortSignal.timeout(6000)});
  const body=await response.text().catch(() => "");
  let payload:any=null;
  try{payload=JSON.parse(body);}catch{}
  if(!response.ok)throw new Error("Telegram ENTRY_2 confirmation failed ("+response.status+"): "+body.slice(0,300));
  if(!payload||payload.ok!==true)throw new Error("Telegram ENTRY_2 confirmation rejected: "+String(payload?.description||"invalid response").slice(0,300));
  const messageId=Number(payload.result?.message_id);
  if(!Number.isSafeInteger(messageId)||messageId<=0)throw new Error("Telegram ENTRY_2 confirmation response missing message_id");
  console.log("[TELEGRAM] accepted type=ENTRY_2_STAY_CONFIRMATION message_id="+messageId);
  return {messageId};
}
export async function sendJarvisUpdate(update:{
  portfolioState:string;
  location:string;
  changes:Array<{pair:string;decision:"STAY IN TRADE"|"EXIT TRADE";reason:string}>;
  summary:string;
  timestamp?:string;
} ){
  const token=process.env.TELEGRAM_BOT_TOKEN,chatId=process.env.TELEGRAM_CHAT_ID;
  if(!token||!chatId)throw new Error("Telegram alerting is not configured: TELEGRAM_BOT_TOKEN/TELEGRAM_CHAT_ID missing");
  const exit=update.changes.some(x=>x.decision==="EXIT TRADE");
  const decision=exit?"EXIT TRADE":"STAY IN TRADE";
  const emoji=exit?"🔴":"🟢";
  const lines=[
    `${emoji} JARVIS — ${decision}`,"",
    ...update.changes.map(x=>`${x.pair}: ${x.decision}${x.reason?" — "+x.reason:""}`),
    "",
    `Time: ${update.timestamp||new Date().toISOString()}`
  ].join("\n");
  const response=await fetch(`https://api.telegram.org/bot${token}/sendMessage`,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({chat_id:chatId,text:lines})});
  if(!response.ok){
    const body=await response.text().catch(()=>"");
    throw new Error(`Telegram JARVIS update failed (${response.status}): ${body.slice(0,300)}`);
  }
}


export async function sendJarvisOpportunity(update:{
  pair:string;
  direction:"LONG"|"SHORT";
  strength:"DEVELOPING"|"CONFIRMED";
  reason:string;
  activePosition?: "LONG"|"SHORT";
  positionConflict?: boolean;
}){
  const token=process.env.TELEGRAM_BOT_TOKEN,chatId=process.env.TELEGRAM_CHAT_ID;
  if(!token||!chatId)throw new Error("Telegram alerting is not configured: TELEGRAM_BOT_TOKEN/TELEGRAM_CHAT_ID missing");
  const conflict=update.positionConflict===true && (update.activePosition==="LONG" || update.activePosition==="SHORT") && update.activePosition!==update.direction;
  const emoji=conflict?"⚠️":update.direction==="LONG"?"🟢":"🔴";
  const title=conflict
    ? "JARVIS — "+update.direction+" REVERSAL WATCH"
    : "JARVIS — "+update.direction+" OPPORTUNITY · "+update.strength;
  const positionLine=conflict
    ? "You’re currently "+update.activePosition+". This is moving against you — review the position."
    : update.activePosition
      ? "You’re already "+update.activePosition+". Jarvis is watching for continuation."
      : "No position. This is a watch signal, not an entry.";
  const lines=[
    emoji+" "+title,
    "",
    update.pair,
    update.reason,
    positionLine,
    "",
    "Jarvis is advisory only. The V29 SIMPLE EMA8/21 + 4H Stoch engine determines the signal."
  ].join("\n");
  const response=await fetch("https://api.telegram.org/bot"+token+"/sendMessage",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({chat_id:chatId,text:lines})});
  if(!response.ok){
    const body=await response.text().catch(()=>"");
    throw new Error("Telegram JARVIS opportunity failed ("+response.status+"): "+body.slice(0,300));
  }
}

export async function sendManagementAlert(update:{
  pair:string;
  direction:"LONG"|"SHORT";
  kind:"TRAIL"|"TRAIL_EXIT"|"RSI_EXTREME"|"1D_REVERSAL"|"4H_REVERSAL"|"4H_MOMENTUM_MISALIGNED"|"STOCH_EXTREME_OPPOSITE"|"STOP_HIT"|"TARGET_HIT"|"PARTIAL_TARGET_HIT"|"EXPIRED";
  reason?:string;
  stop?:number;
  price?:number;
}){
  const token=process.env.TELEGRAM_BOT_TOKEN,chatId=process.env.TELEGRAM_CHAT_ID;
  if(!token||!chatId)throw new Error("Telegram alerting is not configured: TELEGRAM_BOT_TOKEN/TELEGRAM_CHAT_ID missing");
  let text:string;
  // Exit copy is reason-driven. Never label a management exit as a stop hit
  // unless the recorded exit reason is exactly sl_hit.
  if(update.reason==="sl_hit"||update.kind==="STOP_HIT"){
     const stop=Number(update.stop),price=Number(update.price);
     const actualStopReached=Number.isFinite(stop)&&stop>0&&Number.isFinite(price)&&
       (update.direction==="LONG"?price<=stop:price>=stop);
     if(!actualStopReached)throw new Error("Refusing to send STOP_HIT: live price has not reached the original stop level");
     text=`🛑 EXIT — ${update.pair} ${update.direction} hit stop at ${formatPrice(stop)} (live price ${formatPrice(price)})`;
  }else if(update.reason==="4h_ema5_13_misaligned_unprofitable_exit"){
    text=`🛑 EXIT — ${update.pair} ${update.direction}\nClosed: ${formatPrice(update.price)}\nReason: 4H EMA5/13 momentum misalignment while the trade was unprofitable.`;
  }else if(update.reason==="stoch_extreme_opposite_exit"){
    text=`🛑 EXIT — ${update.pair} ${update.direction} closed at ${formatPrice(update.price)} (StochRSI Opposite Extreme)`;
  }else if(update.kind==="EXPIRED"){
    text=`⌛ EXPIRED — ${update.pair} ${update.direction} trade alert is no longer active.`;
  }else if(update.kind==="PARTIAL_TARGET_HIT"){
    text=`💰 TARGET HIT — ${update.pair} ${update.direction} reached the fixed target at ${formatPrice(update.price)}. Close the full position at the fixed target. This is a manual action — CX Switch does not execute exchange orders.`;
  }else if(update.kind==="TARGET_HIT"){
    text=`🎯 TARGET HIT — ${update.pair} ${update.direction} reached ${formatPrice(update.price)}. Close the full position.`;
  }else if(update.kind==="TRAIL"){
    text=`CX — ${update.pair} ${update.direction}. Trail stop raised to ${formatPrice(update.stop)}.`;
  }else if(update.kind==="TRAIL_EXIT"){
    text=`🛑 EXIT — ${update.pair} ${update.direction} closed at ${formatPrice(update.price??update.stop)} (Chandelier Stop)`;
  }else if(update.kind==="RSI_EXTREME"){
    text=`🛑 EXIT — ${update.pair} ${update.direction} closed at ${formatPrice(update.price)} (4H RSI Extreme)`;
  }else if(update.kind==="1D_REVERSAL"){
    text=`🛑 EXIT — ${update.pair} ${update.direction} closed at ${formatPrice(update.price)} (1D EMA Reversal)`;
  }else if(update.kind==="4H_REVERSAL"){
    text=`🛑 EXIT — ${update.pair} ${update.direction} closed at ${formatPrice(update.price)} (4H Structural Exit)`;
  }else{
    text=`🛑 EXIT — ${update.pair} ${update.direction} closed at ${formatPrice(update.price)} (${update.reason||"Management Exit"})`;
  }
  const response=await fetch(`https://api.telegram.org/bot${token}/sendMessage`,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({chat_id:chatId,text})});
  if(!response.ok){
    const body=await response.text().catch(()=>"");
    throw new Error(`Telegram management alert failed (${response.status}): ${body.slice(0,300)}`);
  }
}
