import { createClient, type SupabaseClient } from "@supabase/supabase-js";

export interface MarketContextObservation {
  runId: string;
  symbol: string;
  observedAt: string;
  price: number;
  marketRegime: string;
  signalDirection: string | null;
  signalType: string | null;
  signalEntry: number | null;
  signalStop: number | null;
  signalTarget: number | null;
  macroContext: object;
  assetContext: object;
}

let client: SupabaseClient<any> | null = null;
function getClient(): SupabaseClient<any> {
  if (client) return client;
  const url = process.env.SUPABASE_URL?.trim().replace(/\/$/, "");
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (!url || !key) throw new Error("Market-context observation log requires SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY");
  client = createClient<any>(url, key, { auth: { autoRefreshToken: false, persistSession: false } });
  return client;
}

export async function appendMarketContextObservation(input: MarketContextObservation): Promise<void> {
  const { error } = await getClient().from("market_context_observations").upsert({
    run_id: input.runId,
    symbol: input.symbol,
    observed_at: input.observedAt,
    price: input.price,
    market_regime: input.marketRegime,
    signal_direction: input.signalDirection,
    signal_type: input.signalType,
    signal_entry: input.signalEntry,
    signal_stop: input.signalStop,
    signal_target: input.signalTarget,
    macro_context: input.macroContext,
    asset_context: input.assetContext
  }, { onConflict: "run_id,symbol", ignoreDuplicates: true });
  if (error) throw new Error(`Market-context observation write failed: ${error.message}`);
}
