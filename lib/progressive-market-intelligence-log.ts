import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { evaluateProgressiveMarketIntelligence, type EvidenceSnapshot, type MacroEvidence, type ProgressiveAssessment } from "./progressive-market-intelligence";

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
    .select("asset_context,macro_context")
    .eq("symbol", input.symbol)
    .order("observed_at", { ascending: false })
    .limit(24);
  if (readError) throw new Error("Could not load progressive evidence history: " + readError.message);

  const previousRows = (data ?? []).filter((row: any) => {
    const currentBar = input.assetContext.latestCandleTimestamp;
    const priorBar = row.asset_context?.latestCandleTimestamp;
    return !Number.isFinite(currentBar) || !Number.isFinite(priorBar) || priorBar !== currentBar;
  }).map((row: any) => ({
      asset_context: row.asset_context ?? {},
      macro_context: row.macro_context ?? {}
    }));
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
