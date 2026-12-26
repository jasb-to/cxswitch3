import { NextResponse } from "next/server";
import { AdaptiveStore } from "@/lib/adaptive/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;
export const maxDuration = 15;

/** Read-only dashboard view of the isolated adaptive research namespace. */
export async function GET() {
  try {
    const store = new AdaptiveStore();
    const latest = await store.getLatestScanPointer();
    if (!latest) {
      return NextResponse.json({
        success: true,
        state: "AWAITING_FIRST_SCAN",
        latest: null,
        scan: null,
      }, { headers: { "Cache-Control": "no-store" } });
    }

    const scan = await store.getScan(latest.runKey);
    return NextResponse.json({
      success: true,
      state: scan ? "AVAILABLE" : "SCAN_SNAPSHOT_EXPIRED",
      latest,
      scan,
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
