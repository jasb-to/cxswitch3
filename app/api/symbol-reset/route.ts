import { NextResponse } from "next/server";
import { reconcileSymbolCard, getMarketData, getActiveSignals, claimCronLock, releaseCronLock } from "@/lib/state";
import { runJarvis } from "@/lib/jarvis";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Keep this allowlist aligned with the symbol cards rendered by app/page.tsx.
const PAIRS = new Set(["BTC", "ETH", "SOL", "HYPE", "LIGHTER", "LINK", "VIRTUAL", "DOGE", "ZEC", "SUI", "NEAR"]);

export async function POST(request: Request) {
  const token = `symbol-reset:${Date.now()}:${Math.random().toString(36).slice(2)}`;
  let locked = false;
  try {
    const body = await request.json();
    const pair = String(body?.pair || "").trim().toUpperCase();
    if (!PAIRS.has(pair)) return NextResponse.json({ error: "Invalid symbol" }, { status: 400 });

    // Serialize reset against the cron's active-position read/modify/write cycle.
    // The state-layer reset guards remain as defence in depth for stale writers.
    locked = await claimCronLock(token);
    if (!locked) return NextResponse.json({ error: "A cron cycle is running. Please retry the reset in a few seconds." }, { status: 409 });

    const result = await reconcileSymbolCard(pair);
    // Jarvis is advisory; a refresh failure must not turn a successful reset into
    // a reported reset failure after the live position has already been cleared.
    try {
      const marketData = await getMarketData();
      const activeSignals = await getActiveSignals();
      await runJarvis(marketData, activeSignals);
    } catch (jarvisError) {
      console.warn("[SYMBOL RESET] Reset committed; Jarvis refresh deferred to next cron", jarvisError);
    }
    return NextResponse.json({ success: true, ...result, updatedAt: new Date().toISOString() }, {
      headers: { "Cache-Control": "no-store, no-cache, must-revalidate, proxy-revalidate" },
    });
  } catch (error) {
    console.error("[SYMBOL RESET] Failed", error);
    return NextResponse.json({ error: "Symbol reconciliation failed" }, { status: 500 });
  } finally {
    if (locked) {
      try { await releaseCronLock(token); }
      catch (releaseError) { console.error("[SYMBOL RESET] Could not release cron lock; TTL will clear it", releaseError); }
    }
  }
}
