import { NextResponse } from "next/server";
import { runAndPersistAdaptiveScan } from "@/lib/adaptive/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;
export const maxDuration = 60;

const SYMBOLS = [
  "BTC", "DOGE", "ETH", "HYPE", "LIGHTER", "LINK",
  "NEAR", "SOL", "SUI", "VIRTUAL", "ZEC",
] as const;

/** Independent, authenticated paper scan. This route never invokes V29 or order APIs. */
export async function POST(request: Request) {
  const configuredSecret = process.env.CRON_SECRET;
  if (!configuredSecret) {
    return NextResponse.json({ error: "Adaptive scan authentication is not configured." }, { status: 503 });
  }
  if (request.headers.get("authorization") !== `Bearer ${configuredSecret}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const persisted = await runAndPersistAdaptiveScan({
      symbols: SYMBOLS,
      timeframe: "4H",
      now: Date.now(),
    });
    return NextResponse.json({
      success: true,
      runKey: persisted.runKey,
      scannedAt: persisted.result.scannedAt,
      timeframe: persisted.result.timeframe,
      totalCandidates: persisted.result.totalCandidates,
      advisoryEligible: persisted.result.advisoryEligible,
      candidatesInserted: persisted.candidatesInserted,
      outcomesUpdated: persisted.outcomesUpdated,
      paperSummary: {
        open: persisted.paperSummary.open,
        wins: persisted.paperSummary.wins,
        losses: persisted.paperSummary.losses,
        expired: persisted.paperSummary.expired,
        matured: persisted.paperSummary.matured,
      },
      symbols: persisted.result.symbols.map(item => ({
        symbol: item.symbol,
        marketStatus: item.marketStatus,
        latestClosedCandleAt: item.latestClosedCandleAt,
        regime: item.regime ?? null,
        candidateCount: item.candidateCount,
        reason: item.reason ?? null,
      })),
    });
  } catch (error) {
    console.error("[ADAPTIVE SCAN] Independent paper scan failed:", error);
    return NextResponse.json({
      success: false,
      error: error instanceof Error ? error.message : String(error),
    }, { status: 500 });
  }
}
