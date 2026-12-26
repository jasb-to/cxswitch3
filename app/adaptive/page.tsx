"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { Activity, ArrowLeft, Clock3, Database, Layers3, RefreshCw, ShieldCheck, Target, TrendingDown, TrendingUp, Waves } from "lucide-react";
import { STRATEGY_REGISTRY } from "@/lib/adaptive/registry";

type Candidate = {
  candidate: {
    id: string;
    strategyId: string;
    symbol: string;
    timeframe: string;
    direction: "LONG" | "SHORT";
    regime: string;
    entry: number | null;
    stop: number | null;
    target: number | null;
    rewardRisk: number | null;
    evidence: string[];
    detectedAt: number;
  };
  confidence: string;
  status: string;
  deliveryMode: string;
  reasons: string[];
};
type SymbolScan = {
  symbol: string;
  marketStatus: string;
  latestClosedCandleAt: number | null;
  regime?: string;
  candidateCount: number;
  assessments: Candidate[];
  reason?: string;
};
type Scan = {
  scannedAt: number;
  timeframe: string;
  symbols: SymbolScan[];
  totalCandidates: number;
  advisoryEligible: number;
};
type PerformanceRow = { strategyId: string; regime: string; sampleSize: number; wins: number; averageR: number; profitFactor: number | null; maxDrawdownR: number | null; validationStatus: string };
type PaperSummary = { open: number; wins: number; losses: number; expired: number; matured: number; winRate: number | null; averageR: number | null; profitFactor: number | null; performanceRows: PerformanceRow[] };\ntype PaperCandidate = { assessment: Candidate; status: string; barsObserved: number; firstDetectedAt: number };\ntype RecentOutcome = { candidateId: string; strategyId: string; regime: string; outcomeR: number; status: string; symbol: string; timeframe: string; direction: "LONG" | "SHORT"; exitPrice: number; resolutionReason: string; closedAt: number };
type StatusPayload = {
  success: boolean;
  state: string;
  latest: { scannedAt: number; totalCandidates: number; advisoryEligible: number } | null;
  scan: Scan | null;
  paperSummary?: PaperSummary;
  paperCandidates?: PaperCandidate[];
  recentOutcomes?: RecentOutcome[];
  error?: string;
};

const money = (value: number | null) => value == null || !Number.isFinite(value)
  ? "—"
  : new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: value >= 1000 ? 1 : value >= 1 ? 3 : 6 }).format(value);
const ago = (value?: number | null) => {
  if (!value) return "—";
  const minutes = Math.max(0, Math.floor((Date.now() - value) / 60000));
  if (minutes < 1) return "just now";
  if (minutes < 60) return minutes + "m ago";
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? hours + "h " + (minutes % 60) + "m ago" : Math.floor(hours / 24) + "d ago";
};
const regimeLabel = (value?: string) => (value || "UNKNOWN").replaceAll("_", " ");

export default function AdaptiveIntelligencePage() {
  const [payload, setPayload] = useState<StatusPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [updatedAt, setUpdatedAt] = useState<number | null>(null);

  const refresh = useCallback(async () => {
    try {
      const response = await fetch("/api/adaptive/status", { cache: "no-store" });
      const data = await response.json() as StatusPayload;
      if (!response.ok || !data.success) throw new Error(data.error || "Adaptive status is unavailable.");
      setPayload(data);
      setError(null);
      setUpdatedAt(Date.now());
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not load adaptive intelligence.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
    const timer = setInterval(() => void refresh(), 30000);
    return () => clearInterval(timer);
  }, [refresh]);

  const candidates = useMemo(() => (payload?.paperCandidates ?? [])
    .map((item) => ({ ...item.assessment, paperStatus: item.status, barsObserved: item.barsObserved }))
    .sort((a, b) => b.candidate.detectedAt - a.candidate.detectedAt), [payload]);

  const readyMarkets = payload?.scan?.symbols.filter((item) => item.marketStatus === "READY").length ?? 0;
  const scannedMarkets = payload?.scan?.symbols.length ?? 0;
  const lastScan = payload?.scan?.scannedAt ?? payload?.latest?.scannedAt ?? null;

  return (
    <main className="min-h-screen bg-[#070707] text-white">
      <header className="border-b border-white/[0.08] bg-[#090909]">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-4 px-5 py-4">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-[#dc6b27] font-black text-black">CX</div>
            <div>
              <div className="text-sm font-bold tracking-[0.18em]">CXSWITCH</div>
              <div className="text-[9px] uppercase tracking-[0.18em] text-white/30">Adaptive Intelligence · Research Lab</div>
            </div>
          </div>
          <Link href="/" className="inline-flex items-center gap-2 rounded-lg border border-white/10 px-3 py-2 text-xs text-white/65 transition hover:border-orange-400/40 hover:text-white">
            <ArrowLeft size={14} /> Main console
          </Link>
        </div>
      </header>

      <div className="mx-auto max-w-7xl space-y-6 px-5 py-7">
        <section className="flex flex-col justify-between gap-5 rounded-2xl border border-white/10 bg-[radial-gradient(circle_at_10%_0%,rgba(220,107,39,0.13),transparent_38%),#0b0b0b] p-5 md:flex-row md:items-end md:p-7">
          <div className="max-w-2xl">
            <div className="mb-3 flex items-center gap-2 text-[10px] font-semibold uppercase tracking-[0.2em] text-orange-300">
              <Activity size={13} /> Independent research engine
            </div>
            <h1 className="text-2xl font-semibold tracking-tight md:text-3xl">Adaptive Intelligence</h1>
            <p className="mt-2 max-w-xl text-sm leading-6 text-white/45">
              Ten independent strategy families assess closed market data and current regime conditions.
              Every unvalidated setup remains paper-only. V29 stays separate and authoritative.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="rounded-full border border-orange-400/25 bg-orange-400/[0.08] px-3 py-1.5 text-[10px] font-semibold tracking-wide text-orange-200">PAPER RESEARCH ONLY</span>
            <button onClick={() => void refresh()} className="inline-flex items-center gap-2 rounded-lg border border-white/10 px-3 py-2 text-xs text-white/65 hover:border-white/25 hover:text-white">
              <RefreshCw size={13} /> Refresh
            </button>
          </div>
        </section>

        {error && <div className="rounded-xl border border-red-400/20 bg-red-400/[0.06] px-4 py-3 text-sm text-red-200">{error}</div>}

        <section className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <Metric icon={<Clock3 size={15} />} label="Last adaptive scan" value={ago(lastScan)} detail={lastScan ? new Date(lastScan).toLocaleString() : "No scan recorded"} />
          <Metric icon={<Layers3 size={15} />} label="Markets ready" value={scannedMarkets ? `${readyMarkets} / ${scannedMarkets}` : "—"} detail="Closed 4H candles checked" />
          <Metric icon={<Target size={15} />} label="Paper candidates" value={String(payload?.scan?.totalCandidates ?? "—")} detail="Independent strategy outputs" />
          <Metric icon={<ShieldCheck size={15} />} label="Advisory eligible" value={String(payload?.scan?.advisoryEligible ?? 0)} detail="Requires walk-forward validation" />
        </section>

        <section className="space-y-3">
          <div className="flex items-end justify-between gap-3">
            <div><div className="text-[9px] uppercase tracking-[0.18em] text-white/30">Measured paper outcomes</div><h2 className="mt-1 text-lg font-semibold">Learning & performance</h2></div>
            <span className="text-[9px] text-white/30">Closed candles · conservative stop-first resolution</span>
          </div>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
            <Metric icon={<Activity size={15} />} label="Open paper setups" value={String(payload?.paperSummary?.open ?? 0)} detail="Being monitored" />
            <Metric icon={<TrendingUp size={15} />} label="Paper wins" value={String(payload?.paperSummary?.wins ?? 0)} detail="Target reached first" />
            <Metric icon={<TrendingDown size={15} />} label="Paper losses" value={String(payload?.paperSummary?.losses ?? 0)} detail="Stop reached first" />
            <Metric icon={<Clock3 size={15} />} label="Expired" value={String(payload?.paperSummary?.expired ?? 0)} detail="After 30 closed bars" />
            <Metric icon={<Target size={15} />} label="Matured sample" value={String(payload?.paperSummary?.matured ?? 0)} detail="Resolved outcomes" />
          </div>
          <div className="rounded-xl border border-white/10 bg-[#0b0b0b] p-4 md:p-5">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div><h3 className="text-sm font-semibold">Strategy performance by regime</h3><p className="mt-1 text-[10px] text-white/35">Statistics are descriptive, not proof of edge. Every row remains unvalidated.</p></div>
              <div className="flex gap-4 text-[10px] text-white/45">
                <span>Win rate <b className="ml-1 text-white/80">{payload?.paperSummary?.winRate == null ? "—" : `${(payload.paperSummary.winRate * 100).toFixed(1)}%`}</b></span>
                <span>Avg R <b className="ml-1 text-white/80">{payload?.paperSummary?.averageR == null ? "—" : payload.paperSummary.averageR.toFixed(2)}</b></span>
              </div>
            </div>
            {(payload?.paperSummary?.performanceRows?.length ?? 0) === 0 ? (
              <div className="rounded-lg border border-dashed border-white/10 px-4 py-8 text-center text-xs text-white/35">Performance statistics will appear after paper candidates reach stop, target or expiry.</div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[620px] text-left text-[10px]">
                  <thead className="text-white/30"><tr className="border-b border-white/[0.07]"><th className="py-2 pr-3 font-medium">Strategy</th><th className="py-2 pr-3 font-medium">Regime</th><th className="py-2 pr-3 font-medium">Sample</th><th className="py-2 pr-3 font-medium">Wins</th><th className="py-2 pr-3 font-medium">Average R</th><th className="py-2 pr-3 font-medium">Profit factor</th><th className="py-2 font-medium">Max DD (R)</th></tr></thead>
                  <tbody>{payload!.paperSummary!.performanceRows.slice().sort((a,b) => b.sampleSize-a.sampleSize).map((row) => (
                    <tr key={row.strategyId + row.regime} className="border-b border-white/[0.045] text-white/65">
                      <td className="py-2.5 pr-3 font-semibold text-white/85">{strategyName(row.strategyId)}</td><td className="py-2.5 pr-3">{regimeLabel(row.regime)}</td><td className="py-2.5 pr-3 tabular-nums">{row.sampleSize}</td><td className="py-2.5 pr-3 tabular-nums">{row.wins}</td><td className="py-2.5 pr-3 tabular-nums">{row.averageR.toFixed(2)}</td><td className="py-2.5 pr-3 tabular-nums">{row.profitFactor == null ? "∞" : row.profitFactor.toFixed(2)}</td><td className="py-2.5 tabular-nums">{row.maxDrawdownR?.toFixed(2) ?? "—"}</td>
                    </tr>
                  ))}</tbody>
                </table>
              </div>
            )}
            <div className="mt-3 rounded-lg border border-orange-400/15 bg-orange-400/[0.04] px-3 py-2 text-[9px] leading-5 text-white/40">
              A stop and target touched in the same OHLC candle is recorded as a stop loss because candle data cannot prove intrabar order. Expired setups are marked to the final close. No strategy can become advisory-eligible from these in-sample statistics alone.
            </div>
          </div>
        </section>

        <section className="grid gap-4 lg:grid-cols-[1.35fr_0.65fr]">
          <div className="rounded-xl border border-white/10 bg-[#0b0b0b] p-4 md:p-5">
            <div className="mb-4 flex items-center justify-between gap-3">
              <div><div className="text-[9px] uppercase tracking-[0.18em] text-white/30">Strategy coverage</div><h2 className="mt-1 text-base font-semibold">The ten-strategy library</h2></div>
              <span className="text-[10px] text-white/35">All independent · research-only</span>
            </div>
            <div className="grid gap-2 sm:grid-cols-2">
              {STRATEGY_REGISTRY.map((strategy) => (
                <div key={strategy.id} className="rounded-lg border border-white/[0.07] bg-white/[0.018] p-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-white/85">{strategy.name}</span>
                    <span className="rounded border border-white/10 px-1.5 py-0.5 text-[8px] text-white/35">RESEARCH</span>
                  </div>
                  <p className="mt-1.5 text-[11px] leading-5 text-white/40">{strategy.description}</p>
                </div>
              ))}
            </div>
          </div>

          <div className="rounded-xl border border-white/10 bg-[#0b0b0b] p-4 md:p-5">
            <div className="mb-4 flex items-center gap-2"><Database size={15} className="text-orange-300" /><h2 className="text-base font-semibold">Engine status</h2></div>
            <StatusRow label="Scanner" value={payload?.state === "AVAILABLE" ? "LATEST SNAPSHOT FOUND" : payload?.state === "AWAITING_FIRST_SCAN" ? "AWAITING FIRST RUN" : payload?.state || (loading ? "LOADING" : "UNKNOWN")} />
            <StatusRow label="Schedule" value="Every 4 hours · :47 UTC" />
            <StatusRow label="Market feed" value="Kraken public OHLCV" />
            <StatusRow label="Timeframe" value={payload?.scan?.timeframe || "4H"} />
            <StatusRow label="Storage" value="Separate adaptive namespace" />
            <StatusRow label="V29 integration" value="None · isolated" />
            <div className="mt-4 rounded-lg border border-orange-400/15 bg-orange-400/[0.045] p-3 text-[10px] leading-5 text-white/45">
              This research engine cannot create V29 trades, send Telegram alerts, or place exchange orders.
              A candidate is not a trade recommendation.
            </div>
          </div>
        </section>

        <section className="space-y-3">
          <div className="flex items-end justify-between gap-3">
            <div><div className="text-[9px] uppercase tracking-[0.18em] text-white/30">Live research output</div><h2 className="mt-1 text-lg font-semibold">Strategy candidates</h2></div>
            <div className="text-right text-[9px] text-white/30">Updated {updatedAt ? new Date(updatedAt).toLocaleTimeString() : "—"} · auto-refresh 30s</div>
          </div>
          {candidates.length === 0 ? (
            <div className="rounded-xl border border-dashed border-white/10 bg-[#0b0b0b] px-5 py-12 text-center">
              <Waves size={22} className="mx-auto text-white/25" />
              <div className="mt-3 text-sm font-semibold text-white/65">{loading ? "Loading adaptive research…" : "No paper candidates in the latest scan"}</div>
              <p className="mx-auto mt-1 max-w-md text-xs leading-5 text-white/35">
                {payload?.state === "AWAITING_FIRST_SCAN" ? "The scheduled worker has not published its first scan yet." : "The engine may have scanned successfully without finding a confirmed setup. This is a valid outcome."}
              </p>
            </div>
          ) : (
            <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
              {candidates.map((item) => (
                <article key={item.candidate.id} className="rounded-xl border border-white/10 bg-[#0b0b0b] p-4">
                  <div className="flex items-start justify-between gap-3">
                    <div><div className="text-sm font-bold">{item.candidate.symbol}<span className="ml-1 text-[10px] font-normal text-white/30">/ USD</span></div><div className="mt-1 text-[10px] text-white/40">{strategyName(item.candidate.strategyId)} · {item.candidate.timeframe}</div></div>
                    <span className={`rounded border px-2 py-1 text-[9px] font-bold ${item.candidate.direction === "LONG" ? "border-green-400/20 text-green-300" : "border-red-400/20 text-red-300"}`}>{item.candidate.direction}</span>
                  </div>
                  <div className="mt-4 grid grid-cols-3 gap-2">
                    <Price label="Entry" value={item.candidate.entry} />
                    <Price label="Stop" value={item.candidate.stop} />
                    <Price label="Target" value={item.candidate.target} />
                  </div>
                  <div className="mt-3 flex flex-wrap gap-2 text-[9px] text-white/45">
                    <span className="rounded bg-white/[0.05] px-2 py-1">{regimeLabel(item.candidate.regime)}</span>
                    <span className="rounded bg-white/[0.05] px-2 py-1">{item.paperStatus}</span>
                    <span className="rounded bg-white/[0.05] px-2 py-1">R:R {item.candidate.rewardRisk?.toFixed(2) ?? "—"}</span>
                  </div>
                  <div className="mt-3 border-t border-white/[0.07] pt-3">
                    <div className="text-[9px] uppercase tracking-[0.15em] text-white/30">Evidence</div>
                    <ul className="mt-1 space-y-1">{item.candidate.evidence.slice(0, 3).map((line, index) => <li key={index} className="text-[10px] leading-4 text-white/55">• {line}</li>)}</ul>
                  </div>
                  <div className="mt-3 flex items-center justify-between text-[9px] text-white/35"><span>{item.confidence} · {item.barsObserved} bars observed</span><span>{ago(item.candidate.detectedAt)}</span></div>
                </article>
              ))}
            </div>
          )}
        </section>

        <section className="rounded-xl border border-white/10 bg-[#0b0b0b] p-4 md:p-5">
          <div className="mb-3 flex items-center justify-between gap-3"><div><div className="text-[9px] uppercase tracking-[0.18em] text-white/30">Closed paper positions</div><h2 className="mt-1 text-sm font-semibold">Recent outcomes</h2></div><span className="text-[9px] text-white/30">Last 20 matured candidates</span></div>
          {(payload?.recentOutcomes?.length ?? 0) === 0 ? (
            <div className="rounded-lg border border-dashed border-white/10 px-4 py-7 text-center text-xs text-white/35">No candidates have reached a stop, target or time expiry yet.</div>
          ) : (
            <div className="overflow-x-auto"><table className="w-full min-w-[620px] text-left text-[10px]">
              <thead className="text-white/30"><tr className="border-b border-white/[0.07]"><th className="py-2 pr-3 font-medium">Market</th><th className="py-2 pr-3 font-medium">Strategy</th><th className="py-2 pr-3 font-medium">Direction</th><th className="py-2 pr-3 font-medium">Result</th><th className="py-2 pr-3 font-medium">R multiple</th><th className="py-2 pr-3 font-medium">Exit</th><th className="py-2 font-medium">Closed</th></tr></thead>
              <tbody>{payload!.recentOutcomes!.map((outcome) => (
                <tr key={outcome.candidateId} className="border-b border-white/[0.045] text-white/60">
                  <td className="py-2.5 pr-3 font-semibold text-white/85">{outcome.symbol} <span className="font-normal text-white/30">{outcome.timeframe}</span></td>
                  <td className="py-2.5 pr-3">{strategyName(outcome.strategyId)}</td>
                  <td className="py-2.5 pr-3">{outcome.direction}</td>
                  <td className="py-2.5 pr-3">{outcome.status.replace("PAPER_", "")} · {outcome.resolutionReason.replaceAll("_", " ")}</td>
                  <td className={`py-2.5 pr-3 font-semibold tabular-nums ${outcome.outcomeR >= 0 ? "text-green-300" : "text-red-300"}`}>{outcome.outcomeR > 0 ? "+" : ""}{outcome.outcomeR.toFixed(2)}R</td>
                  <td className="py-2.5 pr-3 tabular-nums">{money(outcome.exitPrice)}</td>
                  <td className="py-2.5 tabular-nums">{ago(outcome.closedAt)}</td>
                </tr>
              ))}</tbody>
            </table></div>
          )}
        </section>

        <section className="rounded-xl border border-white/[0.07] bg-[#0b0b0b] p-4">
          <div className="mb-3 flex items-center gap-2"><Activity size={14} className="text-orange-300" /><h2 className="text-sm font-semibold">Market scan health</h2></div>
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {(payload?.scan?.symbols ?? []).map((item) => (
              <div key={item.symbol} className="flex items-center justify-between gap-3 rounded-lg bg-white/[0.025] px-3 py-2.5">
                <div><div className="text-xs font-semibold">{item.symbol}</div><div className="mt-0.5 text-[9px] text-white/35">{regimeLabel(item.regime)} · {item.latestClosedCandleAt ? ago(item.latestClosedCandleAt) : "No closed candle"}</div></div>
                <span className={`text-[9px] font-bold ${item.marketStatus === "READY" ? "text-green-300" : "text-orange-200"}`}>{item.marketStatus.replaceAll("_", " ")}</span>
              </div>
            ))}
          </div>
          <div className="mt-3 flex items-center gap-2 text-[9px] text-white/30"><TrendingUp size={12} /> Long and short candidates are assessed independently. No winner-take-all selection is used.</div>
        </section>

        <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.07] pt-4 text-[9px] text-white/25">
          <span>V29 remains unchanged · no live execution · no notification dispatch</span>
          <span>Last scan: {lastScan ? new Date(lastScan).toLocaleString() : "Not yet run"}</span>
        </footer>
      </div>
    </main>
  );
}

function strategyName(id: string) {
  return STRATEGY_REGISTRY.find((item) => item.id === id)?.name ?? id;
}
function Metric({ icon, label, value, detail }: { icon: React.ReactNode; label: string; value: string; detail: string }) {
  return <div className="rounded-xl border border-white/10 bg-[#0b0b0b] p-4"><div className="flex items-center gap-2 text-[10px] text-white/35">{icon}{label}</div><div className="mt-3 text-xl font-semibold tabular-nums">{value}</div><div className="mt-1 text-[9px] text-white/30">{detail}</div></div>;
}
function StatusRow({ label, value }: { label: string; value: string }) {
  return <div className="flex items-center justify-between gap-3 border-b border-white/[0.06] py-2 text-[10px]"><span className="text-white/35">{label}</span><span className="text-right font-semibold text-white/70">{value}</span></div>;
}
function Price({ label, value }: { label: string; value: number | null }) {
  return <div className="rounded-lg bg-white/[0.035] p-2"><div className="text-[8px] uppercase text-white/30">{label}</div><div className="mt-1 text-[10px] font-semibold tabular-nums">{money(value)}</div></div>;
}
