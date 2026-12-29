import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { evaluateProgressiveMarketIntelligence, resolveClosed4hBarTimestamp, type EvidenceSnapshot, type MacroEvidence, type ProgressiveAssessment } from "./progressive-market-intelligence";

let client: SupabaseClient<any> | null = null;
function getClient(): SupabaseClient<any> {
  if (client) return client;
  const url = process.env.SUPABASE_URL?.trim().replace(/\/$/, "");
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (!url || !key) throw new Error("Progressive intelligence requires SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY");
  client = createClient<any>(url, key, { auth: { autoRefreshToken: false, persistSession: false } });
  return client;
}

export async function recordProgressiveMarketAssessment(input: {
  symbol: string;
  observedAt: string;
  assetContext: EvidenceSnapshot;
  macroContext: MacroEvidence;
}): Promise<ProgressiveAssessment> {
  const db = getClient();
  const { data, error: readError } = await db
    .from("market_context_observations")
    .select("observed_at,asset_context,macro_context")
    .eq("symbol", input.symbol)
    .order("observed_at", { ascending: false })
    .limit(200);
  if (readError) throw new Error("Could not load progressive evidence history: " + readError.message);

  const currentBar=input.assetContext.latestCandleTimestamp;
  const previousRows=(data??[]).map((row:any)=>{
    const priorBar=resolveClosed4hBarTimestamp(row.asset_context?.latestCandleTimestamp,row.observed_at);
    return {asset_context:{...(row.asset_context??{}),latestCandleTimestamp:priorBar},macro_context:row.macro_context??{}};
  }).filter((row:any)=>!Number.isFinite(currentBar)||row.asset_context.latestCandleTimestamp!==currentBar);
  const assessment = evaluateProgressiveMarketIntelligence({
    asset: input.assetContext,
    macro: input.macroContext,
    previous: previousRows,
    observedAt: input.observedAt
  });

  const { error: writeError } = await db.from("market_intelligence_assessments").upsert({
    symbol: input.symbol,
    observed_at: input.observedAt,
    direction: assessment.direction,
    stage: assessment.stage,
    bullish_score: assessment.bullishScore,
    bearish_score: assessment.bearishScore,
    confidence_gap: assessment.confidenceGap,
    bullish_evidence: assessment.bullishEvidence,
    bearish_evidence: assessment.bearishEvidence,
    assessment
  }, { onConflict: "symbol" });
  if (writeError) throw new Error("Could not persist progressive assessment: " + writeError.message);
  return assessment;
}


export async function getLatestProgressiveAssessments(): Promise<Record<string, ProgressiveAssessment>> {
  const db = getClient();
  const { data, error } = await db
    .from("market_intelligence_assessments")
    .select("symbol,assessment")
    .order("observed_at", { ascending: false });
  if (error) throw new Error("Could not load progressive market assessments: " + error.message);
  const result: Record<string, ProgressiveAssessment> = {};
  for (const row of data ?? []) {
    if (row?.symbol && row?.assessment && !result[row.symbol]) {
      result[row.symbol] = row.assessment as ProgressiveAssessment;
    }
  }
  return result;
}

export async function replayProgressiveMarketIntelligence(): Promise<{
  observations: number; markets: number; results: Array<{direction:string;stage:string;samples4h:number;samples24h:number;avgNext4hPct:number|null;avgNext24hPct:number|null;positiveNext4hPct:number|null;positiveNext24hPct:number|null}>;
}> {
  const db=getClient();
  const {data,error}=await db.from("market_context_observations")
    .select("symbol,observed_at,price,asset_context,macro_context")
    .order("observed_at",{ascending:false}).limit(10000);
  if(error)throw new Error("Could not load replay observations: "+error.message);
  const bySymbol=new Map<string,any[]>();
  for(const raw of [...(data??[])].reverse()){
    const key=String(raw.symbol??"");
    if(!key)continue;
    const row={...raw,asset_context:{...(raw.asset_context??{}),latestCandleTimestamp:resolveClosed4hBarTimestamp(raw.asset_context?.latestCandleTimestamp,raw.observed_at)}};
    const list=bySymbol.get(key)??[];list.push(row);bySymbol.set(key,list);
  }
  const groups=new Map<string,{r4:number[];r24:number[]}>();
  let observationCount=0;
  for(const rows of bySymbol.values()){
    const byClosedBar=new Map<number,any>(),withoutBarTimestamp:any[]=[];
    for(const row of rows){
      const ts=row.asset_context?.latestCandleTimestamp;
      if(typeof ts==="number"&&Number.isFinite(ts))byClosedBar.set(ts,row);
      else withoutBarTimestamp.push(row);
    }
    const bars=[...byClosedBar.values(),...withoutBarTimestamp].sort((a,b)=>String(a.observed_at).localeCompare(String(b.observed_at)));
    observationCount+=bars.length;
    for(let i=0;i<bars.length;i++){
      const row=bars[i],price=Number(row.price);
      if(!Number.isFinite(price)||price<=0)continue;
      const previous=bars.slice(Math.max(0,i-4),i).reverse().map((x:any)=>({asset_context:x.asset_context??{},macro_context:x.macro_context??{}}));
      const assessment=evaluateProgressiveMarketIntelligence({
        asset:row.asset_context??{},macro:row.macro_context??{},previous,observedAt:row.observed_at
      });
      if(assessment.direction==="MIXED"||assessment.stage==="NEUTRAL")continue;
      const key=assessment.direction+"|"+assessment.stage;
      const group=groups.get(key)??{r4:[],r24:[]};
      const addReturn=(offset:number,target:number[])=>{
        const future=bars[i+offset];if(!future)return;
        const futurePrice=Number(future.price);if(!Number.isFinite(futurePrice)||futurePrice<=0)return;
        const raw=(futurePrice-price)/price*100;
        target.push(assessment.direction==="BULLISH"?raw:-raw);
      };
      addReturn(1,group.r4);addReturn(6,group.r24);groups.set(key,group);
    }
  }
  const avg=(xs:number[])=>xs.length?Math.round(xs.reduce((a,b)=>a+b,0)/xs.length*1000)/1000:null;
  const positive=(xs:number[])=>xs.length?Math.round(xs.filter(x=>x>0).length/xs.length*1000)/10:null;
  return {
    observations:observationCount,markets:bySymbol.size,
    results:[...groups.entries()].map(([key,g])=>{
      const [direction,stage]=key.split("|");
      return {direction,stage,samples4h:g.r4.length,samples24h:g.r24.length,avgNext4hPct:avg(g.r4),avgNext24hPct:avg(g.r24),positiveNext4hPct:positive(g.r4),positiveNext24hPct:positive(g.r24)};
    }).sort((a,b)=>a.direction.localeCompare(b.direction)||a.stage.localeCompare(b.stage))
  };
}
