import type { Candle } from "./kraken";

export interface MacroMarketContext {
  source: "coingecko";
  observedAt: number;
  btcDominance: number | null;
  usdtDominance: number | null;
  totalMarketCapUsd: number | null;
  total2MarketCapUsd: number | null;
  total3MarketCapUsd: number | null;
  marketCapChange24hPct: number | null;
  btcDominanceChangeSincePreviousScanPct: number | null;
  usdtDominanceChangeSincePreviousScanPct: number | null;
  totalMarketCapChangeSincePreviousScanPct: number | null;
  regime: "RISK_ON" | "RISK_OFF" | "MIXED" | "UNAVAILABLE";
  summary: string;
}

export interface AssetMarketContext {
  completedDailyDirection: string;
  developingDailyDirection: string;
  dailyCondition: "IMPROVING" | "DETERIORATING" | "STABLE" | "UNAVAILABLE";
  dailyEma8Live: number | null;
  dailyEma21Live: number | null;
  livePriceVsDailyEma8Pct: number | null;
  dailyEmaSpreadPct: number | null;
  fourHourMomentumPct: number | null;
  fourHourEma8: number | null;
  fourHourEma21: number | null;
  priceVsFourHourEma8Pct: number | null;
  lowerHighsLowerLows: boolean;
  bounceAssessment: "COUNTERTREND_BOUNCE" | "RECOVERY_ATTEMPT" | "WEAKENING" | "NO_BOUNCE" | "UNAVAILABLE";
  btcFourHourMomentumPct: number | null;
  contextSummary: string;
}

const finite = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);
const pct = (n: number | null) => n === null ? "unavailable" : (n >= 0 ? "+" : "") + n.toFixed(2) + "%";
function ema(values: number[], period: number): number[] {
  if (!values.length) return [];
  const alpha = 2 / (period + 1);
  const out = [values[0]];
  for (let i = 1; i < values.length; i++) out.push(values[i] * alpha + out[i - 1] * (1 - alpha));
  return out;
}
function percentChange(now: number | null, before: number | null): number | null {
  return finite(now) && finite(before) && before !== 0 ? ((now - before) / before) * 100 : null;
}
function direction(a: number, b: number): string { return a > b ? "LONG" : a < b ? "SHORT" : "NEUTRAL"; }

export async function fetchMacroMarketContext(previous?: MacroMarketContext | null): Promise<MacroMarketContext> {
  try {
    const response = await fetch("https://api.coingecko.com/api/v3/global", {
      cache: "no-store",
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(5000)
    });
    if (!response.ok) throw new Error("CoinGecko global endpoint HTTP " + response.status);
    const payload: any = await response.json();
    const data = payload?.data;
    const caps = data?.total_market_cap;
    const percentages = data?.market_cap_percentage;
    const total = Number(caps?.usd);
    const btcShare = Number(percentages?.btc);
    const usdtShare = Number(percentages?.usdt);
    const ethShare = Number(percentages?.eth);
    if (![total, btcShare, usdtShare, ethShare].every(Number.isFinite) || total <= 0) {
      throw new Error("CoinGecko global response missing market-cap or dominance fields");
    }
    const btcCap = total * btcShare / 100;
    const ethCap = total * ethShare / 100;
    const total2 = Math.max(0, total - btcCap);
    const total3 = Math.max(0, total - btcCap - ethCap);
    const btcDelta = percentChange(btcShare, previous?.btcDominance ?? null);
    const usdtDelta = percentChange(usdtShare, previous?.usdtDominance ?? null);
    const totalDelta = percentChange(total, previous?.totalMarketCapUsd ?? null);
    const marketCapChange = Number(data?.market_cap_change_percentage_24h_usd);
    const capChange24h = Number.isFinite(marketCapChange) ? marketCapChange : null;

    // This is descriptive context only. A single dominance reading never vetoes a signal.
    const riskOffEvidence = (usdtDelta !== null && usdtDelta > 0.03) || (capChange24h !== null && capChange24h < -1);
    const riskOnEvidence = (usdtDelta !== null && usdtDelta < -0.03) || (capChange24h !== null && capChange24h > 1);
    const regime = riskOffEvidence && !riskOnEvidence ? "RISK_OFF" : riskOnEvidence && !riskOffEvidence ? "RISK_ON" : "MIXED";
    const summary = "BTC.D " + btcShare.toFixed(2) + "%; USDT.D " + usdtShare.toFixed(2) + "%; total market cap 24h " + pct(capChange24h) + ". " +
      (regime === "RISK_OFF" ? "Risk-off pressure is elevated." : regime === "RISK_ON" ? "Risk appetite is improving." : "Macro signals are mixed; dominance alone is inconclusive.");
    return {
      source: "coingecko", observedAt: Date.now(), btcDominance: btcShare, usdtDominance: usdtShare,
      totalMarketCapUsd: total, total2MarketCapUsd: total2, total3MarketCapUsd: total3,
      marketCapChange24hPct: capChange24h, btcDominanceChangeSincePreviousScanPct: btcDelta,
      usdtDominanceChangeSincePreviousScanPct: usdtDelta, totalMarketCapChangeSincePreviousScanPct: totalDelta,
      regime, summary
    };
  } catch (error) {
    console.warn("[MARKET INTELLIGENCE] Global macro feed unavailable; V29 signal engine continues without it:", String(error));
    return {
      source: "coingecko", observedAt: Date.now(), btcDominance: null, usdtDominance: null,
      totalMarketCapUsd: null, total2MarketCapUsd: null, total3MarketCapUsd: null,
      marketCapChange24hPct: null, btcDominanceChangeSincePreviousScanPct: null,
      usdtDominanceChangeSincePreviousScanPct: null, totalMarketCapChangeSincePreviousScanPct: null,
      regime: "UNAVAILABLE", summary: "Global market data unavailable. No effect on V29 signals."
    };
  }
}

function dailyClosesFrom4h(candles: Candle[]): number[] {
  const sorted = [...candles].filter(c => finite(c.timestamp) && finite(c.close)).sort((a,b)=>a.timestamp-b.timestamp);
  const byDay = new Map<string, number>();
  for (const candle of sorted) byDay.set(new Date(candle.timestamp).toISOString().slice(0,10), candle.close);
  return [...byDay.values()];
}

export function buildAssetMarketContext(
  candles4h: Candle[], currentPrice: number, completedDailyDirection: string,
  btcCandles4h: Candle[] = [], stochK?: number
): AssetMarketContext {
  const closes = candles4h.filter(c => finite(c.close) && c.close > 0).map(c => c.close);
  const dailyCloses = dailyClosesFrom4h(candles4h);
  let dailyEma8Live: number | null = null, dailyEma21Live: number | null = null;
  let dailySpreadPct: number | null = null, liveVsEma8: number | null = null;
  let developingDailyDirection = "UNAVAILABLE";
  let dailyCondition: AssetMarketContext["dailyCondition"] = "UNAVAILABLE";
  if (dailyCloses.length >= 22 && finite(currentPrice) && currentPrice > 0) {
    const completed8 = ema(dailyCloses, 8), completed21 = ema(dailyCloses, 21);
    const liveCloses = [...dailyCloses];
    liveCloses[liveCloses.length - 1] = currentPrice;
    const live8 = ema(liveCloses, 8), live21 = ema(liveCloses, 21);
    dailyEma8Live = live8.at(-1)!; dailyEma21Live = live21.at(-1)!;
    developingDailyDirection = direction(dailyEma8Live, dailyEma21Live);
    dailySpreadPct = (dailyEma8Live - dailyEma21Live) / dailyEma21Live * 100;
    liveVsEma8 = (currentPrice - dailyEma8Live) / dailyEma8Live * 100;
    const priorSpread = (completed8.at(-2)! - completed21.at(-2)!) / completed21.at(-2)! * 100;
    const currentSpread = dailySpreadPct;
    const slope8 = completed8.at(-1)! - completed8.at(-4)!;
    dailyCondition = currentSpread < priorSpread - 0.03 || slope8 < 0 ? "DETERIORATING" :
      currentSpread > priorSpread + 0.03 && slope8 > 0 ? "IMPROVING" : "STABLE";
  }

  const e8 = ema(closes, 8), e21 = ema(closes, 21);
  const fourHourEma8 = e8.length ? e8.at(-1)! : null;
  const fourHourEma21 = e21.length ? e21.at(-1)! : null;
  const momentum = closes.length >= 4 ? percentChange(closes.at(-1)!, closes.at(-4)!) : null;
  const priceVs4hEma8 = fourHourEma8 && finite(currentPrice) ? (currentPrice - fourHourEma8) / fourHourEma8 * 100 : null;
  const recent = candles4h.slice(-4);
  const lowerHighsLowerLows = recent.length >= 4 &&
    recent[3].high < recent[2].high && recent[2].high < recent[1].high &&
    recent[3].low < recent[2].low && recent[2].low < recent[1].low;
  const btcCloses = btcCandles4h.filter(c=>finite(c.close)&&c.close>0).map(c=>c.close);
  const btcMomentum = btcCloses.length >= 4 ? percentChange(btcCloses.at(-1)!,btcCloses.at(-4)!) : null;
  const bounce = momentum !== null && momentum > 0 && (stochK === undefined || stochK < 35);
  const belowFast = priceVs4hEma8 !== null && priceVs4hEma8 < 0;
  const belowSlow = fourHourEma21 !== null && currentPrice < fourHourEma21;
  const countertrend = bounce && (belowFast || belowSlow || (btcMomentum !== null && btcMomentum < -0.5));
  const bounceAssessment: AssetMarketContext["bounceAssessment"] =
    countertrend ? "COUNTERTREND_BOUNCE" : bounce && !belowFast && !belowSlow ? "RECOVERY_ATTEMPT" :
    lowerHighsLowerLows ? "WEAKENING" : bounce ? "RECOVERY_ATTEMPT" : "NO_BOUNCE";
  const contextSummary = [
    "Daily " + completedDailyDirection + " / developing " + developingDailyDirection + " (" + dailyCondition.toLowerCase() + ")",
    "live price vs daily EMA8 " + pct(liveVsEma8),
    "4H momentum " + pct(momentum),
    "bounce assessment " + bounceAssessment.replaceAll("_"," ").toLowerCase(),
    btcMomentum === null ? "BTC 4H momentum unavailable" : "BTC 4H momentum " + pct(btcMomentum)
  ].join("; ");
  return {
    completedDailyDirection, developingDailyDirection, dailyCondition, dailyEma8Live, dailyEma21Live,
    livePriceVsDailyEma8Pct: liveVsEma8, dailyEmaSpreadPct: dailySpreadPct,
    fourHourMomentumPct: momentum, fourHourEma8, fourHourEma21, priceVsFourHourEma8Pct: priceVs4hEma8,
    lowerHighsLowerLows, bounceAssessment, btcFourHourMomentumPct: btcMomentum, contextSummary
  };
}
