"use client";

import { useEffect, useState } from "react";

type AssessmentRecord = {
  id: string;
  symbol: string;
  observed_at: string;
  forecast_quantiles: { latest_completed_close?: number; steps?: { timestamp: string; p10: number; p50: number; p90: number }[] };
  forecast_median: number;
  assessment: {
    model_bias?: string;
    forecast_move_pct?: number;
    forecast_range_pct?: number;
    forecast_signal_alignment?: string;
    trend_outlook?: string;
    momentum_agreement?: string;
    volatility?: string;
    atr_pct?: number | null;
    price_extended?: boolean;
    recent_5_candle_move_pct?: number | null;
    correlated_assets?: { symbol: string; correlation: number }[];
    summary?: string;
    caveat?: string;
  };
  model_id: string;
  model_version?: string;
};

export default function HuggingFaceAssessment({ symbol }: { symbol: string }) {
  const [record, setRecord] = useState<AssessmentRecord | null>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "empty" | "error">("loading");

  useEffect(() => {
    let live = true;
    async function load() {
      try {
        const response = await fetch(`/api/huggingface-intelligence?symbol=${encodeURIComponent(symbol)}`, { cache: "no-store" });
        const data = await response.json();
        if (!live) return;
        if (!response.ok || !data.connected) {
          setStatus("error");
          return;
        }
        setRecord(data.assessment ?? null);
        setStatus(data.assessment ? "ready" : "empty");
      } catch {
        if (live) setStatus("error");
      }
    }
    load();
    const timer = setInterval(load, 60000);
    return () => { live = false; clearInterval(timer); };
  }, [symbol]);

  const ageMinutes = record ? Math.max(0, Math.floor((Date.now() - Date.parse(record.observed_at)) / 60000)) : null;
  const fresh = ageMinutes !== null && ageMinutes <= 300;
  const a = record?.assessment;

  return (
    <div className="mt-3 border-t border-white/[0.07] pt-3">
      <div className="flex items-center justify-between gap-2">
        <div className="text-[8px] font-bold tracking-wider text-orange-300">HUGGING FACE · CHRONOS-3 MINI</div>
        <span className={`rounded border px-1.5 py-0.5 text-[7px] font-bold tracking-wider ${status === "ready" && fresh ? "border-green-500/30 text-green-300" : "border-amber-500/30 text-amber-300"}`}>
          {status === "loading" ? "LOADING" : status === "ready" ? fresh ? "LIVE ASSESSMENT" : "STALE ASSESSMENT" : status === "empty" ? "AWAITING FIRST RUN" : "NOT CONNECTED"}
        </span>
      </div>
      {status === "ready" && record && a ? (
        <>
          <div className="mt-2 text-[9px] leading-5 text-white/70">{a.summary || "Forecast stored; assessment summary unavailable."}</div>
          <div className="mt-2 grid grid-cols-2 gap-2">
            <div className="rounded-md border border-white/[0.06] bg-white/[0.02] p-2"><div className="text-[7px] tracking-widest text-white/30">24H FORECAST</div><div className="mt-1 text-[10px] font-bold text-orange-300">{a.model_bias || "—"} · {typeof a.forecast_move_pct === "number" ? `${a.forecast_move_pct >= 0 ? "+" : ""}${a.forecast_move_pct.toFixed(2)}%` : "—"}</div></div>
            <div className="rounded-md border border-white/[0.06] bg-white/[0.02] p-2"><div className="text-[7px] tracking-widest text-white/30">SIGNAL AGREEMENT</div><div className="mt-1 text-[10px] font-bold text-white/75">{a.forecast_signal_alignment || "—"}</div></div><div className="rounded-md border border-white/[0.06] bg-white/[0.02] p-2"><div className="text-[7px] tracking-widest text-white/30">TREND OUTLOOK</div><div className="mt-1 text-[10px] font-bold text-white/75">{a.trend_outlook || "—"}</div></div>
            <div className="rounded-md border border-white/[0.06] bg-white/[0.02] p-2"><div className="text-[7px] tracking-widest text-white/30">4H MOMENTUM</div><div className="mt-1 text-[10px] font-bold text-white/75">{a.momentum_agreement || "—"}</div></div>
            <div className="rounded-md border border-white/[0.06] bg-white/[0.02] p-2"><div className="text-[7px] tracking-widest text-white/30">VOLATILITY / EXTENSION</div><div className="mt-1 text-[10px] font-bold text-white/75">{a.volatility || "—"} · {a.price_extended ? "EXTENDED" : "NOT EXTENDED"}</div></div>
          </div>
          {!!a.correlated_assets?.length && <div className="mt-2 text-[8px] text-white/45">Correlated: {a.correlated_assets.map(x => `${x.symbol} (${x.correlation.toFixed(2)})`).join(" · ")}</div>}
          <div className="mt-2 text-[7px] text-white/25">Updated {ageMinutes}m ago · {record.model_id} · CPU inference</div>
          {!fresh && <div className="mt-1 text-[8px] text-amber-300/80">This assessment is stale. Do not rely on it as current market context.</div>}
          <div className="mt-2 text-[7px] leading-4 text-white/30">{a.caveat || "Advisory forecast only. V29 remains authoritative and unchanged."}</div>
        </>
      ) : (
        <div className="mt-2 text-[9px] leading-5 text-white/45">
          {status === "loading" ? "Checking for the latest model assessment…" : status === "empty" ? "The model has passed its CPU inference test. Live market assessments will appear after the worker is configured and its first run completes." : "The assessment service is not yet connected. No forecast or trading recommendation is being generated."}
        </div>
      )}
    </div>
  );
}
