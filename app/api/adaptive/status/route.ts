import { NextResponse } from "next/server";
import { AdaptiveStore } from "@/lib/adaptive/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;
export const maxDuration = 30;

/** Read-only dashboard view of the isolated adaptive research namespace. */
export async function GET() {
  try {
    const store = new AdaptiveStore();
    const latest = await store.getLatestScanPointer();
    const [paperSummary, paperCandidates, recentOutcomes] = await Promise.all([
      store.getPaperSummary(),
      store.getOpenPaperCandidates(),
      store.getRecentPaperOutcomes(20),
    ]);
    if (!latest) {
      return NextResponse.json({
        success: true,
        state: "AWAITING_FIRST_SCAN",
        latest: null,
        scan: null,
        paperSummary,
        paperCandidates,
        recentOutcomes,
      }, { headers: { "Cache-Control": "no-store" } });
    }

    const storedScan = await store.getScan(latest.runKey);
    const scan = storedScan ? {
      ...storedScan,
      // Candle history is retained privately for outcome resolution, not sent
      // to the browser or duplicated in the dashboard response.
      symbols: storedScan.symbols.map(({ lifecycleCandles: _bars, ...symbol }) => symbol),
    } : null;
    return NextResponse.json({
      success: true,
      state: scan ? "AVAILABLE" : "SCAN_SNAPSHOT_EXPIRED",
      latest,
      scan,
      paperSummary,
      paperCandidates,
      recentOutcomes,
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("[ADAPTIVE STATUS] Read failed:", error);
    return NextResponse.json({
      success: false,
      state: "UNAVAILABLE",
      error: error instanceof Error ? error.message : String(error),
    }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
}
