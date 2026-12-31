// app/api/signals/route.ts — canonical dashboard state + alert validity
import { NextResponse } from "next/server";
import { getActiveSignals, getSignalHistory, getDashboardSignalHistory, getLatestAlerts, getMarketData, getLastCronRun, getCardResets } from "@/lib/state";
import { CXSWITCH_VERSION, ENTRY_ARCHITECTURE, DAILY_BIAS } from "@/lib/version";
import { getJarvisSnapshot } from "@/lib/jarvis";
import { shouldHold } from "@/lib/strategy";
import { getLatestProgressiveAssessments } from "@/lib/progressive-market-intelligence-log";
import { evaluateProgressiveMarketIntelligence, type ProgressiveAssessment } from "@/lib/progressive-market-intelligence";

export const runtime="nodejs";
export const dynamic="force-dynamic";
export const revalidate=0;

type AlertState="VALID"|"STALE"|"INVALID";
function alertValidity(h:any,price:number,_now:number,_isActivePosition=false){
  if(!h)return{state:"STALE" as AlertState,reason:"No alert recorded"};
  if(h.status!=="ACTIVE")return{state:(h.status==="SL_HIT"||h.status==="FAILED")?"INVALID":"STALE" as AlertState,reason:h.exitReason||h.status};
  if(Number(h.version??0)<29)return{state:"STALE" as AlertState,reason:"Legacy V28 alert superseded by V29 SIMPLE"};
  if(h.direction==="LONG"&&price<=h.stop)return{state:"INVALID" as AlertState,reason:"Price is at/below V29 SIMPLE stop"};
  if(h.direction==="SHORT"&&price>=h.stop)return{state:"INVALID" as AlertState,reason:"Price is at/above V29 SIMPLE stop"};
  const finalTarget=h.tp2??h.target;
  if(finalTarget!==undefined&&h.direction==="LONG"&&price>=finalTarget)return{state:"STALE" as AlertState,reason:"V29 SIMPLE full target reached"};
  if(finalTarget!==undefined&&h.direction==="SHORT"&&price<=finalTarget)return{state:"STALE" as AlertState,reason:"V29 SIMPLE full target reached"};
  return{state:"VALID" as AlertState,reason:"V29 SIMPLE alert remains active until fixed stop or target"};
}

function momentumState(h:any,m:any,management?:any):"IN TRADE"|"OUT OF TRADE"{
  if(!h||h.status!=="ACTIVE")return"OUT OF TRADE";
  if(management?.managementState==="EXIT")return"OUT OF TRADE";
  return"IN TRADE";
}
function momentumStatus(h:any,m:any,management?:any){
  const state=momentumState(h,m,management);
  return state==="IN TRADE"
    ? {icon:"🟢",label:"STAY IN TRADE",detail:"Active position; management has no confirmed exit condition."}
    : {icon:"🔴",label:"EXIT TRADE",detail:"No active position or a confirmed exit condition is present."};
}
function managementAdvice(h:any,m:any){
  if(!h||h.status!=="ACTIVE")return null;
  if(Number(h.version??0)<29)return{managementState:"EXIT",status:"failed",recommendation:"⚪ LEGACY ALERT",reason:"This is a V28 alert; it is not managed by the V29 SIMPLE strategy.",nextAction:"REVIEW LEGACY POSITION"};
  const price=Number(m?.currentPrice??m?.price);
  const candles=Array.isArray(m?.momentumCandles4h)?m.momentumCandles4h:[];
  if(!Number.isFinite(price)||!candles.length)return null;
  const hold=shouldHold(h,candles,price);
  if(hold.reason==="sl_hit")
    return{managementState:"EXIT",status:"failed",recommendation:"🔴 EXIT TRADE",reason:"V29 SIMPLE fixed stop reached. Close the full position.",exitPrice:hold.exitPrice,nextAction:"EXIT FULL POSITION"};
  if(hold.reason==="tp_hit")
    return{managementState:"EXIT",status:"healthy",recommendation:"🟢 TARGET HIT",reason:"V29 SIMPLE single full target reached. Close the full position.",exitPrice:hold.exitPrice,nextAction:"CLOSE FULL POSITION"};
  return{managementState:"STAY",status:"healthy",recommendation:"🟢 STAY IN TRADE",reason:"V29 SIMPLE thesis remains active. No partial profit-taking or indicator-based exit.",nextAction:`HOLD · SL ${h.stop} · TARGET ${h.tp2??h.target}`};
}

function latestAlertMomentum(pair:string,history:any[],market:any,activePosition?:any){
  const now=Date.now();
  // Confirmed positions remain managed regardless of how old their entry alert is.
  // Only an unexecuted/latest alert is subject to the 24-hour display window.
  const h=activePosition?.status==="ACTIVE"?activePosition:history.filter((x:any)=>x?.pair===pair&&x?.status==="ACTIVE"&&Number.isFinite(Number(x.timestamp))).sort((a:any,b:any)=>b.timestamp-a.timestamp)[0];
  if(!h||Number(h.version??0)<29)return null;
  const price=Number(market?.currentPrice??market?.price);
  const candles=Array.isArray(market?.momentumCandles4h)?market.momentumCandles4h:[];
  if(!Number.isFinite(price)||!candles.length)return null;
  const hold=shouldHold(h,candles,price,now);
  const pnlPct=Math.round(((price-h.entry)/h.entry*(h.direction==="LONG"?1:-1))*10000)/100;
  return {signalId:String(h.id),direction:h.direction,entry:Number(h.entry),currentPrice:price,pnlPct,managementState:hold.managementState,reason:hold.reason,newStop:hold.newStop??null,recommendation:hold.recommendation};
}

export async function GET(){
  const activeSignals=await getActiveSignals(),recentSignalHistory=await getSignalHistory(),signalHistory=await getDashboardSignalHistory(recentSignalHistory),persistedLatest=await getLatestAlerts(),cardResets=await getCardResets(),marketData=await getMarketData(),lastCronRun=await getLastCronRun(),jarvisSnapshot=await getJarvisSnapshot(),progressiveAssessments=await getLatestProgressiveAssessments().catch((error):Record<string,ProgressiveAssessment>=>{console.warn("[PROGRESSIVE INTELLIGENCE] dashboard read failed:",String(error));return {}; }),now=Date.now();
  const historyById=new Map(recentSignalHistory.map((h:any)=>[h.id,h]));
  const activeForDisplay=activeSignals.map((s:any)=>{
    const historical:any=historyById.get(s.id)??recentSignalHistory.filter((h:any)=>h.pair===s.pair&&h.direction===s.direction&&h.status==="ACTIVE").sort((a:any,b:any)=>b.timestamp-a.timestamp)[0];
    return {...s,context:s.context??historical?.context,sizeMultiplier:s.sizeMultiplier??historical?.context?.sizeMultiplier};
  });
  const activeByPair:Record<string,any>=Object.fromEntries(activeForDisplay.map((s:any)=>[s.pair,s]));
  const v29LatestAlerts=Object.fromEntries(Object.entries(persistedLatest).map(([pair,h]:any)=>{const m=Array.isArray(marketData)?marketData.find((x:any)=>x?.pair===pair):undefined;const active=activeByPair[pair];const price=m?.currentPrice??m?.price??h.entry;const v=alertValidity(h,price,now,!!active);const management=active?managementAdvice(active,m):null;const validity=management&&v.state==="VALID"?{...v,reason:`${management.recommendation} — ${management.reason}`}:v;return[pair,{...h,target:h.tp2,tp1:h.tp1,tp2:h.tp2,managementAdvice:management,momentumState:momentumState(active,m,management),momentumStatus:momentumStatus(active,m,management),currentPrice:price,ageMinutes:Math.round((now-h.timestamp)/60000),validity}];}));
  const latestAlerts=v29LatestAlerts;
  const momentumByPair:Record<string,any>=Object.fromEntries((Array.isArray(marketData)?marketData:[]).map((m:any)=>[m.pair,latestAlertMomentum(m.pair,recentSignalHistory,m,activeByPair[m.pair])]));
  const liveMarketData=(Array.isArray(marketData)?marketData:[]).map((m:any)=>{const progressiveAssessment=progressiveAssessments[m.pair]??(m.marketContext?evaluateProgressiveMarketIntelligence({asset:m.marketContext,macro:m.marketIntelligence??{},observedAt:new Date().toISOString()}):null);const a:any=activeByPair[m.pair];const momentumState=momentumByPair[m.pair]??null;const clean={...m,momentumState,progressiveAssessment};delete clean.momentumCandles4h;if(!a||a.status!=="ACTIVE")return clean;return{...clean,price:m.currentPrice??m.price,alertState:a.validity?.state||"VALID",alertType:a.type,alertDirection:a.direction,alertEntry:a.entry,alertTimestamp:a.timestamp};});
  const enrichedActive=activeForDisplay.map((s:any)=>{const m=Array.isArray(marketData)?marketData.find((x:any)=>x?.pair===s.pair):undefined;const price=m?.currentPrice??m?.price??s.entry;const management=managementAdvice(s,m);const jarvis=jarvisSnapshot?.pairs?.[s.pair];const entry2Confirmation=signalHistory.filter((h:any)=>h.pair===s.pair&&h.direction===s.direction&&h.type==="ENTRY_2"&&h.status==="OBSERVATION"&&Number(h.timestamp)>Number(s.timestamp)).sort((a:any,b:any)=>b.timestamp-a.timestamp)[0];return{...s,entry2Confirmation:entry2Confirmation?{timestamp:Number(entry2Confirmation.timestamp)}:null,scale:s.type,tp1:s.tp1,tp2:s.tp2,expectedMove:s.entry&&s.tp2?Math.round(Math.abs(s.tp2-s.entry)/s.entry*1000)/10:0,currentPrice:price,unrealizedPnlPct:Math.round(((price-s.entry)/s.entry*(s.direction==="LONG"?1:-1))*10000)/100,ageMinutes:Math.round((now-s.timestamp)/60000),validity:alertValidity(s,price,now,true),managementAdvice:management,managementState:management?.managementState??"STAY",managementRecommendation:management?.recommendation??"🟢 STAY IN TRADE",jarvisVerdict:jarvis?.verdict??"GOOD",jarvisReason:jarvis?.reason??"No active Jarvis warning",momentumState:momentumState(s,m,management),momentumStatus:momentumStatus(s,m,management),meta:{status:s.status,ageMinutes:Math.round((now-s.timestamp)/60000),actionable:s.status==="ACTIVE",state:"POSITION_ACTIVE"}};});
  const enrichedHistory=signalHistory.map((h:any)=>({...h,scale:h.type,tp1:h.tp1,tp2:h.tp2,meta:{ageMinutes:Math.round((now-h.timestamp)/60000),status:h.status}}));
  const historyLogs=signalHistory.slice().sort((a,b)=>b.timestamp-a.timestamp).slice(0,8).map((h:any)=>`[ALERT] ${h.pair} — ${h.direction} ${h.type} @ ${h.entry} | SL ${h.stop} | TARGET ${h.tp2??h.target??"—"} | ${h.status}`);
  const unifiedPairLogs=liveMarketData.flatMap((m:any)=>{
    const pair=m.pair;
    const active=enrichedActive.find((x:any)=>x.pair===pair);
    const latest=latestAlerts[pair];
    const j=jarvisSnapshot?.pairs?.[pair];
    const signal=active?"none":latest?.validity?.state==="VALID"?`${latest.direction} ${latest.type}`:"none";
    const position=active?`${active.direction}@${active.entry} SL=${active.stop} TARGET=${active.tp2??active.target??"—"}`:"none";
    const management=active?.managementAdvice?.recommendation||"—";
    const jarvis=j?.verdict||"watch";
    const activity=Array.isArray(m.strategyActivity)?m.strategyActivity.map((item:string)=>`[ACTIVITY] ${pair} | ${item}`):[];
    return [`[PAIR] ${pair} | 1D EMA8/21=${m.dailyDirection||"—"} | 4H Stoch K=${m.stochK4h??"—"} | SIGNAL=${signal} | POSITION=${position} | MANAGEMENT=${management} | JARVIS=${jarvis}`,...activity];
  });
  const logs=[`[SYSTEM] CXSwitch v${CXSWITCH_VERSION} | ${ENTRY_ARCHITECTURE} | ${DAILY_BIAS}`,`[CRON] Last run ${lastCronRun?new Date(lastCronRun).toISOString():"not recorded"}`,...unifiedPairLogs,...historyLogs,`[CRON] State: active=${enrichedActive.length} marketData=${liveMarketData.length} history=${signalHistory.length} latest=${Object.keys(latestAlerts).length}`].slice(0,40);
  const response=NextResponse.json({version:CXSWITCH_VERSION,architecture:ENTRY_ARCHITECTURE,dailyBias:DAILY_BIAS,activeSignals:enrichedActive,signalHistory:enrichedHistory,marketData:liveMarketData,latestAlerts,cardResets,logs,system:{version:CXSWITCH_VERSION,lastCronRun,lastCronAgeMs:lastCronRun?now-lastCronRun:null,activePositions:enrichedActive.length,latestAlerts:Object.keys(latestAlerts).length,historyEntries:signalHistory.length},updatedAt:new Date(now).toISOString()});
  response.headers.set("Cache-Control","no-store, no-cache, must-revalidate, proxy-revalidate");response.headers.set("Pragma","no-cache");response.headers.set("Expires","0");return response;
}