#!/usr/bin/env node
/**
 * Exact V29 LONG-side historical replay, 2021-01 through 2023-12.
 * Binance Vision public Spot 4H monthly klines. No credentials or live actions.
 *
 * Rules copied from current lib/strategy.ts without importing or modifying it:
 * - completed UTC daily candles, exactly six consecutive closed 4H bars
 * - daily EMA8 > EMA21 (EMA seed = first close)
 * - closed 4H TradingView-style Stoch RSI K < 20 (strict, K only)
 * - fill at next 4H open
 * - fixed 2x ATR(14) stop / 5x ATR(14) target
 * - no EMA cross exit, Stoch exit, TTL, time stop, ADD, or rearm gate
 * - stop takes precedence if stop and target are touched in one 4H candle
 *
 * Metrics are per-pair and sequential pooled R diagnostics, not a portfolio
 * backtest: there is no capital allocation or portfolio-wide concurrency cap.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const I4 = 4 * 60 * 60 * 1000;
const DAY = 24 * 60 * 60 * 1000;
const FIRST_MONTH = "2021-01";
const LAST_MONTH = "2023-12";
const COSTS_BPS = [0, 20, 40];
const STOP_ATR = 2;
const TARGET_ATR = 5;
const START_WARMUP_DAILY = 25;

// Same currently-supported CX Switch pair universe, with only spot pairs
// which existed during some/all of the requested period included in the fetch.
const SYMBOLS = [
  { pair: "BTC", symbol: "BTCUSDT", availableFrom: "2021-01" },
  { pair: "ETH", symbol: "ETHUSDT", availableFrom: "2021-01" },
  { pair: "SOL", symbol: "SOLUSDT", availableFrom: "2021-01" },
  { pair: "DOGE", symbol: "DOGEUSDT", availableFrom: "2021-01" },
  { pair: "LINK", symbol: "LINKUSDT", availableFrom: "2021-01" },
  { pair: "ZEC", symbol: "ZECUSDT", availableFrom: "2021-01" },
  { pair: "NEAR", symbol: "NEARUSDT", availableFrom: "2021-01" },
  { pair: "SUI", symbol: "SUIUSDT", availableFrom: "2023-05" },
  { pair: "HYPE", symbol: "HYPEUSDT", availableFrom: "2024-11" },
  { pair: "VIRTUAL", symbol: "VIRTUALUSDT", availableFrom: "2024-11" },
];

const iso = t => new Date(t).toISOString();
const mean = xs => xs.length ? xs.reduce((a,b)=>a+b,0)/xs.length : null;
const percentile = (values, p) => {
  if (!values.length) return null;
  const sorted = [...values].sort((a,b)=>a-b);
  const pos = (sorted.length - 1) * p;
  const lo = Math.floor(pos), hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
};
const round = (x, digits = 4) => x === null || !Number.isFinite(x) ? null : Number(x.toFixed(digits));

function monthRange(first, last) {
  const result = [];
  let [year, month] = first.split("-").map(Number);
  const [endYear, endMonth] = last.split("-").map(Number);
  while (year < endYear || (year === endYear && month <= endMonth)) {
    result.push(year + "-" + String(month).padStart(2,"0"));
    month++;
    if (month === 13) { month = 1; year++; }
  }
  return result;
}
async function pool(items, limit, fn) {
  let next = 0;
  await Promise.all(Array.from({length:Math.min(limit,items.length)},async()=>{
    while (true) {
      const i = next++;
      if (i >= items.length) return;
      await fn(items[i],i);
    }
  }));
}
async function downloadMonth(symbol, month, tmp) {
  const filename = symbol + "-4h-" + month + ".zip";
  const url = "https://data.binance.vision/data/spot/monthly/klines/" + symbol + "/4h/" + filename;
  const response = await fetch(url, {
    signal: AbortSignal.timeout(45000),
    headers: { "User-Agent": "CXSwitch-V29-LongResearch/1.0" },
  });
  if (response.status === 404) return { missing: true, rows: [] };
  if (!response.ok) throw new Error("HTTP " + response.status + " " + url);
  const zip = path.join(tmp, filename);
  fs.writeFileSync(zip, Buffer.from(await response.arrayBuffer()));
  const csv = execFileSync("unzip", ["-p", zip], { encoding: "utf8", maxBuffer: 80 * 1024 * 1024 });
  const rows = [];
  for (const line of csv.trim().split(/\r?\n/)) {
    const values = line.split(",");
    if (values.length < 6) continue;
    let timestamp = Number(values[0]);
    if (timestamp > 1e14) timestamp = Math.floor(timestamp / 1000);
    const candle = {
      timestamp,
      open: Number(values[1]),
      high: Number(values[2]),
      low: Number(values[3]),
      close: Number(values[4]),
      volume: Number(values[5]),
    };
    if (!Number.isFinite(timestamp) ||
        ![candle.open,candle.high,candle.low,candle.close,candle.volume].every(Number.isFinite) ||
        candle.close <= 0 || candle.high < candle.low || timestamp % I4 !== 0) continue;
    rows.push(candle);
  }
  fs.rmSync(zip,{force:true});
  return { missing: false, rows };
}

async function loadPair(config) {
  const startMonth = config.availableFrom > FIRST_MONTH ? config.availableFrom : FIRST_MONTH;
  if (startMonth > LAST_MONTH) {
    return {
      candles: [],
      coverage: {
        pair: config.pair, symbol: config.symbol, requestedFrom: FIRST_MONTH, requestedTo: LAST_MONTH,
        availableFrom: config.availableFrom, bars4h: 0, skipped: "Listed after the research window",
        monthsAvailable: 0, monthsMissing: 0, archiveErrors: [],
      },
    };
  }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(),"cx-v29-long-"));
  const months = monthRange(startMonth,LAST_MONTH);
  const rows = [], stats = [];
  await pool(months,4,async month=>{
    try {
      const result = await downloadMonth(config.symbol,month,tmp);
      stats.push({month,missing:result.missing,rows:result.rows.length});
      rows.push(...result.rows);
    } catch (error) {
      stats.push({month,error:String(error).slice(0,180)});
    }
  });
  fs.rmSync(tmp,{recursive:true,force:true});
  rows.sort((a,b)=>a.timestamp-b.timestamp);
  const unique=[];
  for(const candle of rows) if(!unique.length || unique.at(-1).timestamp!==candle.timestamp) unique.push(candle);
  const candles=unique.filter(c=>Number.isFinite(c.timestamp+I4));
  const coverage={
    pair:config.pair,symbol:config.symbol,requestedFrom:FIRST_MONTH,requestedTo:LAST_MONTH,
    availableFrom:config.availableFrom,bars4h:candles.length,
    from:candles[0]?iso(candles[0].timestamp):null,to:candles.at(-1)?iso(candles.at(-1).timestamp+I4):null,
    monthsAvailable:stats.filter(x=>!x.missing&&!x.error).length,
    monthsMissing:stats.filter(x=>x.missing).length,
    archiveErrors:stats.filter(x=>x.error).slice(0,6),
  };
  return {candles,coverage};
}

/** Exact V29 EMA convention: recursive EMA seeded from the first close. */
function ema(values, period) {
  if (!values.length) return [];
  const alpha=2/(period+1), out=[values[0]];
  for(let i=1;i<values.length;i++) out.push(values[i]*alpha+out[i-1]*(1-alpha));
  return out;
}

/** Exact V29 UTC-day aggregation: only six 4H candles at 00,04,08,12,16,20 UTC. */
function dailyBars(candles) {
  const groups=new Map();
  for(const candle of candles) {
    const day=Math.floor(candle.timestamp/DAY)*DAY;
    const group=groups.get(day)??[];
    group.push(candle);
    groups.set(day,group);
  }
  return [...groups.entries()]
    .filter(([day,bars])=>bars.length===6&&bars.every((c,i)=>c.timestamp===day+i*I4))
    .map(([timestamp,bars])=>({
      timestamp,open:bars[0].open,high:Math.max(...bars.map(c=>c.high)),
      low:Math.min(...bars.map(c=>c.low)),close:bars[5].close,
      volume:bars.reduce((s,c)=>s+c.volume,0),
    }))
    .sort((a,b)=>a.timestamp-b.timestamp);
}

/** V29 strategy.ts Wilder RSI series: round RSI to one decimal at each point. */
function rsiSeriesAligned(closes, period=14) {
  const out=Array(closes.length).fill(null);
  if(closes.length<period+1)return out;
  let avgGain=0,avgLoss=0;
  for(let i=1;i<=period;i++){
    const change=closes[i]-closes[i-1];
    if(change>0)avgGain+=change;else avgLoss+=Math.abs(change);
  }
  avgGain/=period;avgLoss/=period;
  out[period]=Math.round((avgLoss===0?100:100-100/(1+avgGain/avgLoss))*10)/10;
  for(let i=period+1;i<closes.length;i++){
    const change=closes[i]-closes[i-1];
    avgGain=(avgGain*(period-1)+Math.max(change,0))/period;
    avgLoss=(avgLoss*(period-1)+Math.max(-change,0))/period;
    const value=avgLoss===0?100:100-100/(1+avgGain/avgLoss);
    out[i]=Math.round(value*10)/10;
  }
  return out;
}

/** V29 Stoch RSI K only: 14 RSI values, 3-SMA K, strict threshold checked later. */
function stochKSeries(closes) {
  const rsi=rsiSeriesAligned(closes), raw=Array(closes.length).fill(null), k=Array(closes.length).fill(null);
  for(let i=27;i<closes.length;i++){
    const window=rsi.slice(i-13,i+1);
    if(window.length!==14||window.some(v=>!Number.isFinite(v)))continue;
    const low=Math.min(...window),high=Math.max(...window);
    raw[i]=high===low?50:(rsi[i]-low)/(high-low)*100;
  }
  for(let i=29;i<closes.length;i++){
    const values=raw.slice(i-2,i+1);
    if(values.length===3&&values.every(Number.isFinite)){
      k[i]=Math.round((values.reduce((a,b)=>a+b,0)/3)*10)/10;
    }
  }
  return k;
}

/**
 * Match the live cron's default 90-day OHLC window. Each historical decision
 * is calculated from only the preceding 90 days, rather than all earlier data.
 */
function rollingV29Features(candles, lookbackDays = 90) {
  const directions=Array(candles.length).fill(null);
  const stochK=Array(candles.length).fill(null);
  const allDaily=dailyBars(candles);
  let dailyStart=0,dailyEnd=-1,barStart=0;
  for(let i=0;i<candles.length;i++){
    const closeTimestamp=candles[i].timestamp+I4;
    const cutoff=closeTimestamp-lookbackDays*DAY;
    while(dailyEnd+1<allDaily.length && allDaily[dailyEnd+1].timestamp+DAY<=closeTimestamp) dailyEnd++;
    while(dailyStart<=dailyEnd && allDaily[dailyStart].timestamp<cutoff) dailyStart++;
    const dailyWindow=allDaily.slice(dailyStart,dailyEnd+1);
    if(dailyWindow.length>=START_WARMUP_DAILY){
      const dailyCloses=dailyWindow.map(c=>c.close);
      const e8=ema(dailyCloses,8).at(-1),e21=ema(dailyCloses,21).at(-1);
      directions[i]=e8>e21?"LONG":e8<e21?"SHORT":null;
    }
    while(barStart<i && candles[barStart].timestamp<cutoff)barStart++;
    const rollingCloses=candles.slice(barStart,i+1).map(c=>c.close);
    const latestK=stochKSeries(rollingCloses).at(-1);
    stochK[i]=Number.isFinite(latestK)?latestK:null;
  }
  return{directions,stochK};
}

/** V29 simple ATR: mean of the last 14 True Ranges, including the current closed candle. */
function atrAt(candles,index,period=14) {
  if(index<period)return null;
  const ranges=[];
  for(let i=index-period+1;i<=index;i++){
    const c=candles[i],previous=candles[i-1];
    ranges.push(Math.max(c.high-c.low,Math.abs(c.high-previous.close),Math.abs(c.low-previous.close)));
  }
  return ranges.reduce((a,b)=>a+b,0)/ranges.length;
}

/**
 * Map the most recent fully closed daily candle to each closed 4H signal candle.
 * This reproduces aggregateTo1D(candles4h.slice(0, i+1)) at every historical step.
 */
function quantiles(values) {
  return {
    median:round(percentile(values,0.5),4),
    p90:round(percentile(values,0.9),4),
  };
}

function closeTrade(position,candle,reason,exitPrice,exitTimestamp) {
  const grossPct=(exitPrice-position.entry)/position.entry*100;
  const grossR=(exitPrice-position.entry)/(position.atr*STOP_ATR);
  const heldBars=Math.max(1,Math.round((exitTimestamp-position.entryTimestamp)/I4));
  return {
    pair:position.pair,direction:"LONG",
    signalTimestamp:position.signalTimestamp,entryTimestamp:position.entryTimestamp,exitTimestamp,
    entry:position.entry,exit:exitPrice,atr14:position.atr,stop:position.stop,target:position.target,
    reason,grossPct,grossR,heldBars,holdingHours:heldBars*4,
    maeAtr:position.maeAtr,mfeAtr:position.mfeAtr,
    year:new Date(position.entryTimestamp).getUTCFullYear(),
  };
}

function replayPair(pair,candles) {
  if(candles.length<100)return{pair,bars:candles.length,dailyBars:0,trades:[],openAtEnd:[],skipped:"Insufficient historical candles"};
  const daily=dailyBars(candles);
  const {directions,stochK}=rollingV29Features(candles,90);
  const atrPctByYear={};
  const trades=[],openAtEnd=[];
  let position=null;
  let candidateCount=0;

  for(let i=40;i<candles.length-1;i++){
    const candle=candles[i];
    if(position && i>=position.entryIndex){
      const adverse=Math.max(0,(position.entry-candle.low)/position.atr);
      const favourable=Math.max(0,(candle.high-position.entry)/position.atr);
      position.maeAtr=Math.max(position.maeAtr,adverse);
      position.mfeAtr=Math.max(position.mfeAtr,favourable);
      const stopHit=candle.low<=position.stop;
      const targetHit=candle.high>=position.target;
      if(stopHit||targetHit){
        // Exact V29 stop-first rule if both levels are touched in one 4H candle.
        let reason,exit;
        if(stopHit){
          reason="SL_HIT";
          exit=candle.open<=position.stop?candle.open:position.stop;
        }else{
          reason="TP_HIT";
          exit=candle.open>=position.target?candle.open:position.target;
        }
        trades.push(closeTrade(position,candle,reason,exit,candle.timestamp+I4));
        position=null;
      }
    }
    if(position)continue;

    // Exact V29 LONG condition: completed daily EMA8 > EMA21 and closed 4H Stoch K < 20.
    if(directions[i]!=="LONG" || !Number.isFinite(stochK[i]) || !(stochK[i]<20))continue;
    const volatility=atrAt(candles,i,14);
    if(!(volatility>0))continue;
    candidateCount++;
    const next=candles[i+1],entry=next.open;
    if(!Number.isFinite(entry)||entry<=0)continue;
    position={
      pair,direction:"LONG",signalTimestamp:candle.timestamp+I4,
      entryTimestamp:next.timestamp,entryIndex:i+1,entry,atr:volatility,
      stop:entry-STOP_ATR*volatility,target:entry+TARGET_ATR*volatility,
      maeAtr:0,mfeAtr:0,
    };
  }

  if(position){
    const last=candles.at(-1),exit=last.close;
    const grossPct=(exit-position.entry)/position.entry*100;
    const grossR=(exit-position.entry)/(position.atr*STOP_ATR);
    openAtEnd.push({
      pair,entry:position.entry,lastClose:exit,entryTimestamp:position.entryTimestamp,
      signalTimestamp:position.signalTimestamp,markToMarketPct:grossPct,markToMarketR:grossR,
      barsHeld:Math.max(0,Math.round((last.timestamp+I4-position.entryTimestamp)/I4)),
      atr14:position.atr,stop:position.stop,target:position.target,
    });
  }

  // Volatility diagnostics over all valid 4H bars in calendar year 2021.
  for(let i=14;i<candles.length;i++){
    if(new Date(candles[i].timestamp).getUTCFullYear()!==2021)continue;
    const a=atrAt(candles,i,14);
    if(!(a>0))continue;
    const year="2021";
    (atrPctByYear[year]??=[]).push(a/candles[i].close*100);
  }

  return {
    pair,bars:candles.length,dailyBars:daily.length,
    from:iso(candles[0].timestamp),to:iso(candles.at(-1).timestamp+I4),
    candidateCount,trades,openAtEnd,atrPctByYear,
  };
}

function stats(trades,costBps) {
  const rows=trades.map(t=>{
    const costR=(costBps/10000*t.entry)/(t.atr14*STOP_ATR);
    return {...t,costR,netR:t.grossR-costR,netPct:t.grossPct-costBps/100};
  });
  const wins=rows.filter(t=>t.netR>0),losses=rows.filter(t=>t.netR<0);
  const totalWin=wins.reduce((s,t)=>s+t.netR,0),totalLoss=-losses.reduce((s,t)=>s+t.netR,0);
  let equity=0,peak=0,maxDrawdownR=0;
  for(const t of rows.sort((a,b)=>a.entryTimestamp-b.entryTimestamp)){
    equity+=t.netR;
    peak=Math.max(peak,equity);
    maxDrawdownR=Math.max(maxDrawdownR,peak-equity);
  }
  const holdings=rows.map(t=>t.holdingHours/24);
  return {
    trades:rows.length,
    wins:wins.length,losses:losses.length,
    winRatePct:rows.length?round(wins.length/rows.length*100,2):null,
    expectancyR:round(mean(rows.map(t=>t.netR)),4),
    expectancyPctPerTrade:round(mean(rows.map(t=>t.netPct)),4),
    profitFactor:totalLoss>0?round(totalWin/totalLoss,3):totalWin>0?"Infinity":null,
    averageHoldingDays:round(mean(holdings),2),
    medianHoldingDays:round(percentile(holdings,0.5),2),
    totalNetR:round(rows.reduce((s,t)=>s+t.netR,0),3),
    maxDrawdownR:round(maxDrawdownR,3),
    targetHits:rows.filter(t=>t.reason==="TP_HIT").length,
    stopHits:rows.filter(t=>t.reason==="SL_HIT").length,
    byYear:Object.fromEntries([2021,2022,2023].map(year=>{
      const annual=rows.filter(t=>new Date(t.entryTimestamp).getUTCFullYear()===year);
      return [String(year),{
        trades:annual.length,
        winRatePct:annual.length?round(annual.filter(t=>t.netR>0).length/annual.length*100,2):null,
        expectancyR:round(mean(annual.map(t=>t.netR)),4),
        averageHoldingDays:round(mean(annual.map(t=>t.holdingHours/24)),2),
        stopHits:annual.filter(t=>t.reason==="SL_HIT").length,
        targetHits:annual.filter(t=>t.reason==="TP_HIT").length,
      }];
    })),
  };
}

function drawdownByPair(pairResults,costBps) {
  return pairResults.map(result=>({
    pair:result.pair,
    ...stats(result.trades,costBps),
    openAtEnd:result.openAtEnd,
  }));
}

async function main() {
  const coverage=[],pairResults=[];
  for(const config of SYMBOLS){
    const loaded=await loadPair(config);
    coverage.push(loaded.coverage);
    if(!loaded.candles.length){
      console.log("SKIP "+config.pair+": "+(loaded.coverage.skipped??"no candles"));
      continue;
    }
    const result=replayPair(config.pair,loaded.candles);
    pairResults.push(result);
    console.log("DATA "+config.pair+": bars="+result.bars+" daily="+result.dailyBars+" from="+result.from+" to="+result.to+" candidates="+result.candidateCount+" trades="+result.trades.length);
  }

  const allTrades=pairResults.flatMap(x=>x.trades).sort((a,b)=>a.entryTimestamp-b.entryTimestamp);
  const allOpen=pairResults.flatMap(x=>x.openAtEnd);
  const annualVolatility=pairResults.flatMap(x=>x.atrPctByYear["2021"]??[]);
  const year2021=allTrades.filter(t=>new Date(t.entryTimestamp).getUTCFullYear()===2021);
  const stopMae=year2021.filter(t=>t.reason==="SL_HIT").map(t=>t.maeAtr);
  const targetMae=year2021.filter(t=>t.reason==="TP_HIT").map(t=>t.maeAtr);
  const report={
    generatedAt:new Date().toISOString(),
    source:"Binance Vision public Spot monthly 4H klines",
    dateWindow:"2021-01-01 to 2023-12-31 UTC",
    universe:SYMBOLS.map(x=>({pair:x.pair,symbol:x.symbol,availableFrom:x.availableFrom})),
    rules:{
      direction:"Completed UTC daily EMA8 strictly above EMA21; EMA seeded from first daily close",
      trigger:"Closed 4H Stoch RSI K strictly below 20; Wilder RSI(14), each RSI value rounded 1 decimal, Stoch window14, K SMA3 rounded 1 decimal; K only, no K/D crossover",
      entry:"Next 4H candle open after trigger candle closes",
      volatility:"ATR(14) is the simple arithmetic mean of last 14 True Ranges including signal candle",
      stop:"2x 4H ATR(14) below next-4H-open entry",
      target:"5x 4H ATR(14) above next-4H-open entry",
      management:"No TTL, EMA exit, Stoch exit, trailing stop, partial target, ADD, hysteresis, rearm gate, or extra filter. At most one active position per pair. Stop-first when both stop and target are hit in the same candle.",
      costs:"Round-trip 0, 20, 40 basis points deducted from directional price return per closed trade.",
      maxDrawdown:"Sequential trade-equity drawdown measured in cumulative net R. Cross-asset pooled curve orders all trades by entry timestamp; it is not a capital-weighted portfolio backtest and assumes no portfolio cap.",
      openAtEnd:"Positions still open at 2023-12-31 are excluded from closed-trade statistics and separately marked to market at the final close.",
      volatilityAssessment:"2021 ATR14 as percentage of close (median/p90) and 2021 LONG stop/target outcomes; OHLC only and stop-first convention.",
      limitations:"Spot OHLC rather than futures. No order book, funding, latency, or portfolio sizing. Results are historical simulation and not a guarantee of future performance.",
    },
    coverage,
    aggregate:COSTS_BPS.map(bps=>({
      roundTripCostBps:bps,
      pooledClosedTrades:stats(allTrades,bps),
      byPair:drawdownByPair(pairResults,bps),
      openAtEnd:allOpen,
    })),
    "2021Volatility":{
      atr14PctOfClose:quantiles(annualVolatility),
      validBars:annualVolatility.length,
      longTrades:year2021.length,
      stopHits:year2021.filter(t=>t.reason==="SL_HIT").length,
      targetHits:year2021.filter(t=>t.reason==="TP_HIT").length,
      stopHitPct:year2021.length?round(year2021.filter(t=>t.reason==="SL_HIT").length/year2021.length*100,2):null,
      stopTradeMaeAtr:quantiles(stopMae),
      targetTradeMaeAtr:quantiles(targetMae),
      netExpectancyRAt40bps:stats(year2021,40).expectancyR,
    assessment:year2021.length<30?"Too few 2021 LONG trades for a firm stop-survival conclusion":
      stats(year2021,40).expectancyR>0
        ? "The 2x ATR stop remained viable in the 2021 sample: expectancy stayed positive after 40bps costs, although the stop was hit on "+round(year2021.filter(t=>t.reason==="SL_HIT").length/year2021.length*100,2)+"% of closed trades."
        : "The 2x ATR stop did not produce positive expectancy in the 2021 sample after 40bps costs.",
    },
    perPair:pairResults.map(x=>({
      pair:x.pair,bars:x.bars,dailyBars:x.dailyBars,from:x.from,to:x.to,
      signalCandidates:x.candidateCount,closedTrades:x.trades,
      openAtEnd:x.openAtEnd,atrPct2021:quantiles(x.atrPctByYear["2021"]??[]),
    })),
  };
  fs.mkdirSync("artifacts",{recursive:true});
  fs.writeFileSync("artifacts/v29-long-side-2021-2023.json",JSON.stringify(report,null,2));
  console.log("V29_LONG_SIDE_SUMMARY",JSON.stringify({
    coverage:coverage.map(x=>({pair:x.pair,bars4h:x.bars4h,from:x.from,to:x.to,skipped:x.skipped})),
    aggregate:report.aggregate.map(x=>({cost:x.roundTripCostBps,pooled:x.pooledClosedTrades})),
    volatility2021:report["2021Volatility"],
    openAtEnd:allOpen,
  },null,2));
}

if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href){
  main().catch(error=>{console.error(error);process.exitCode=1;});
}
