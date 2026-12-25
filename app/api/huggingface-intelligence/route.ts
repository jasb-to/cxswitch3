import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;

export async function GET(request: Request) {
  const url = process.env.SUPABASE_URL?.trim().replace(/\/$/, "");
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (!url || !key) {
    return NextResponse.json({ connected: false, reason: "Supabase server credentials are unavailable." }, { status: 503 });
  }

  const { searchParams } = new URL(request.url);
  const symbol = (searchParams.get("symbol") || "").toUpperCase();
  if (!/^[A-Z0-9]{2,16}$/.test(symbol)) {
    return NextResponse.json({ connected: false, reason: "A valid symbol is required." }, { status: 400 });
  }

  try {
    const response = await fetch(
      `${url}/rest/v1/hf_intelligence_history?select=id,symbol,observed_at,forecast_quantiles,forecast_median,assessment,model_id,model_version&symbol=eq.${encodeURIComponent(symbol)}&order=observed_at.desc&limit=1`,
      {
        headers: {
          apikey: key,
          Authorization: `Bearer ${key}`,
          Accept: "application/json",
        },
        cache: "no-store",
        signal: AbortSignal.timeout(8000),
      },
    );
    if (!response.ok) {
      const detail = await response.text();
      console.error("[HF intelligence] Supabase read failed", response.status, detail.slice(0, 500));
      return NextResponse.json({ connected: false, reason: "AI assessment storage is temporarily unavailable." }, { status: 502 });
    }
    const rows = await response.json();
    return NextResponse.json({ connected: true, assessment: rows[0] ?? null }, {
      headers: { "Cache-Control": "no-store, max-age=0" },
    });
  } catch (error) {
    console.error("[HF intelligence] read failed", error);
    return NextResponse.json({ connected: false, reason: "AI assessment could not be loaded." }, { status: 502 });
  }
}
