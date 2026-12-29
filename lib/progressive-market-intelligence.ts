export type MarketDirection = "BULLISH" | "BEARISH" | "MIXED";
export type EvidenceStage = "NEUTRAL" | "WATCH" | "DEVELOPING" | "CONFIRMED";

export interface EvidenceSnapshot {
  dailyCondition?: string;
  dailyDirection?: string;
  developingDailyDirection?: string;
  fourHourMomentumPct?: number | null;
  latestCandleDirection?: string;
  latestCandleCloseLocationPct?: number | null;
  lowerHighsLowerLows?: boolean;
  higherHighsHigherLows?: boolean;
  nearestSupport?: number | null;
  nearestSupportDistancePct?: number | null;
  nearestResistance?: number | null;
  nearestResistanceDistancePct?: number | null;
  sweptPreviousLowAndReclaimed?: boolean;
  sweptPreviousHighAndRejected?: boolean;
  trendlineDistancePct?: number | null;
  currentPrice?: number | null;
  latestCandleTimestamp?: number | null;
  [key: string]: unknown;
}
export interface MacroEvidence {
  regime?: string;
  marketCapChange24hPct?: number | null;
  usdtDominanceChangeSincePreviousScanPct?: number | null;
}
export interface ProgressiveAssessment {
  direction: MarketDirection;
  stage: EvidenceStage;
  bullishScore: number;
  bearishScore: number;
  confidenceGap: number;
  bullishEvidence: string[];
  bearishEvidence: string[];
  evidenceChanges: string[];
  observedAt: string;
  version: 2;
}
type Previous = { asset_context?: EvidenceSnapshot; macro_context?: MacroEvidence };
const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const FOUR_HOURS_MS=4*60*60*1000;
// Legacy observation rows predate latestCandleTimestamp. Their last completed
// Kraken 4H candle is the UTC 4H bucket immediately before the observation bucket.
export function resolveClosed4hBarTimestamp(exactTimestamp: unknown, observedAt: string | number): number | null {
  if(finite(exactTimestamp))return exactTimestamp;
  const observedMs=typeof observedAt==="number"?observedAt:Date.parse(observedAt);
  if(!Number.isFinite(observedMs))return null;
  return Math.floor(observedMs/FOUR_HOURS_MS)*FOUR_HOURS_MS-FOUR_HOURS_MS;
}
const side = (value: unknown): "BULLISH" | "BEARISH" | null => {
  const v=String(value??"").toUpperCase();
  return v==="LONG"||v==="BULL"||v==="BULLISH"?"BULLISH":v==="SHORT"||v==="BEAR"||v==="BEARISH"?"BEARISH":null;
};
function uniqueClosedBars(rows: Previous[]): Previous[] {
  const seen=new Set<number>();
  return rows.filter(row=>{
    const ts=row.asset_context?.latestCandleTimestamp;
    if(!finite(ts))return true;
    if(seen.has(ts))return false;
    seen.add(ts);return true;
  });
}
function evidenceFor(snapshot: EvidenceSnapshot, macro: MacroEvidence, previous: Previous[]) {
  const bullish: Record<string, number> = {};
  const bearish: Record<string, number> = {};
  const add=(target:Record<string,number>,key:string,score:number)=>{target[key]=Math.max(target[key]??0,score);};
  const dailySide=side(snapshot.developingDailyDirection)||side(snapshot.dailyDirection);
  const dailyBull=Math.max(snapshot.dailyCondition==="IMPROVING"?1.5:0,dailySide==="BULLISH"?1.25:0);
  const dailyBear=Math.max(snapshot.dailyCondition==="DETERIORATING"?1.5:0,dailySide==="BEARISH"?1.25:0);
  if(dailyBull)add(bullish,"daily_trend",dailyBull);
  if(dailyBear)add(bearish,"daily_trend",dailyBear);

  const momentum=snapshot.fourHourMomentumPct;
  const bullMomentum=finite(momentum)&&momentum>0.25?1.5:0;
  const bearMomentum=finite(momentum)&&momentum< -0.25?1.5:0;
  const bullCandle=snapshot.latestCandleDirection==="BULLISH"?0.5:0;
  const bearCandle=snapshot.latestCandleDirection==="BEARISH"?0.5:0;
  if(bullMomentum||bullCandle)add(bullish,"momentum",Math.min(1.75,bullMomentum+bullCandle));
  if(bearMomentum||bearCandle)add(bearish,"momentum",Math.min(1.75,bearMomentum+bearCandle));

  if(snapshot.lowerHighsLowerLows===true)add(bearish,"structure",2);
  if(snapshot.higherHighsHigherLows===true)add(bullish,"structure",2);

  // Proximity is an early heads-up, not a requirement to wait for a formal break.
  if(finite(snapshot.trendlineDistancePct)&&snapshot.trendlineDistancePct<=0.8&&dailySide){
    add(dailySide==="BULLISH"?bullish:bearish,"trendline_pressure",1);
  }
  if(finite(snapshot.nearestSupportDistancePct)&&snapshot.nearestSupportDistancePct<=0.8){
    if(snapshot.sweptPreviousLowAndReclaimed===true||(finite(snapshot.latestCandleCloseLocationPct)&&snapshot.latestCandleCloseLocationPct>=65))
      add(bullish,"support_defence",1);
  }
  if(finite(snapshot.nearestResistanceDistancePct)&&snapshot.nearestResistanceDistancePct<=0.8){
    if(snapshot.sweptPreviousHighAndRejected===true||(finite(snapshot.latestCandleCloseLocationPct)&&snapshot.latestCandleCloseLocationPct<=35))
      add(bearish,"resistance_rejection",1);
  }
  if(snapshot.sweptPreviousLowAndReclaimed===true)add(bullish,"liquidity_reclaim",1);
  if(snapshot.sweptPreviousHighAndRejected===true)add(bearish,"liquidity_rejection",1);

  // Compare price with the prior confirmed swing level to detect breaks and failed retests.
  const price=snapshot.currentPrice;
  if(finite(price)){
    const resistanceCandidates=previous.flatMap(row=>{
      const asset=row.asset_context??{},level=asset.nearestResistance,priorPrice=asset.currentPrice;
      return finite(level)&&finite(priorPrice)&&priorPrice<=level?[{level,priorPrice}]:[];
    });
    const supportCandidates=previous.flatMap(row=>{
      const asset=row.asset_context??{},level=asset.nearestSupport,priorPrice=asset.currentPrice;
      return finite(level)&&finite(priorPrice)&&priorPrice>=level?[{level,priorPrice}]:[];
    });
    const latestPreviousPrice=previous[0]?.asset_context?.currentPrice;
    for(const candidate of resistanceCandidates){
      const level=candidate.level;
      const crossedAbove=previous.some(row=>{const p=row.asset_context?.currentPrice;return finite(p)&&p>level*1.001;});
      if(price>level*1.001&&finite(latestPreviousPrice)&&latestPreviousPrice<=level*1.001)add(bullish,"resistance_break",1.5);
      if(crossedAbove&&price<level&&(level-price)/level<=0.015)add(bearish,"failed_resistance_retest",1.5);
    }
    for(const candidate of supportCandidates){
      const level=candidate.level;
      const crossedBelow=previous.some(row=>{const p=row.asset_context?.currentPrice;return finite(p)&&p<level*0.999;});
      if(price<level*0.999&&finite(latestPreviousPrice)&&latestPreviousPrice>=level*0.999)add(bearish,"support_break",1.5);
      if(crossedBelow&&price>level&&(price-level)/level<=0.015)add(bullish,"successful_support_reclaim",1.5);
    }
  }
  if(macro.regime==="RISK_ON")add(bullish,"macro",1);
  if(macro.regime==="RISK_OFF")add(bearish,"macro",1);
  return {bullish,bearish};
}
function scoreWithPersistence(current:Record<string,number>,previous:Array<{bullish?:Record<string,number>;bearish?:Record<string,number>}>,sideName:"bullish"|"bearish"){
  let score=Object.values(current).reduce((sum,value)=>sum+value,0);
  for(const key of Object.keys(current)){
    const count=previous.slice(0,3).filter(row=>Number(row?.[sideName]?.[key]??0)>0).length;
    if(count>=2)score+=0.5;
  }
  return Math.round(score*100)/100;
}
function stageFor(score:number):EvidenceStage{return score>=5?"CONFIRMED":score>=3?"DEVELOPING":score>=1.5?"WATCH":"NEUTRAL";}
export function evaluateProgressiveMarketIntelligence(input:{asset:EvidenceSnapshot;macro:MacroEvidence;previous?:Previous[];observedAt?:string}):ProgressiveAssessment{
  const previousRows=uniqueClosedBars(input.previous??[]);
  const current=evidenceFor(input.asset,input.macro,previousRows);
  const previous=previousRows.map(row=>evidenceFor(row.asset_context??{},row.macro_context??{},[]));
  const bullishScore=scoreWithPersistence(current.bullish,previous,"bullish");
  const bearishScore=scoreWithPersistence(current.bearish,previous,"bearish");
  const gap=Math.abs(bullishScore-bearishScore);
  const direction:MarketDirection=gap<1||Math.max(bullishScore,bearishScore)<1.5?"MIXED":bullishScore>bearishScore?"BULLISH":"BEARISH";
  // Changes are measured against the most recent distinct closed 4H bar.
  // Persistence scoring above still uses the prior three distinct bars.
  const latestPrevious=previous[0]??{bullish:{},bearish:{}};
  const currentKeys=new Set([
    ...Object.keys(current.bullish).map(key=>"BULLISH:"+key),
    ...Object.keys(current.bearish).map(key=>"BEARISH:"+key)
  ]);
  const priorKeys=new Set([
    ...Object.keys(latestPrevious.bullish??{}).map(key=>"BULLISH:"+key),
    ...Object.keys(latestPrevious.bearish??{}).map(key=>"BEARISH:"+key)
  ]);
  const evidenceChanges:string[]=[];
  for(const key of currentKeys)if(!priorKeys.has(key))evidenceChanges.push("NEW: "+key.replace(":"," ").replaceAll("_"," "));
  for(const key of priorKeys)if(!currentKeys.has(key))evidenceChanges.push("FADED: "+key.replace(":"," ").replaceAll("_"," "));
  return {
    direction,stage:direction==="MIXED"?"NEUTRAL":stageFor(Math.max(bullishScore,bearishScore)),
    bullishScore,bearishScore,confidenceGap:Math.round(gap*100)/100,
    bullishEvidence:Object.keys(current.bullish),bearishEvidence:Object.keys(current.bearish),
    evidenceChanges,observedAt:input.observedAt??new Date().toISOString(),version:2
  };
}
