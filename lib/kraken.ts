const KRAKEN_API_URL = "https://api.kraken.com";

export interface Candle {
  timestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

let lastReq = 0;
// Pace request starts globally across concurrent pair calculations. The old
// delay checked lastReq before awaiting, allowing a burst of simultaneous calls.
const MIN_MS = 250;
let requestStartQueue: Promise<void> = Promise.resolve();

async function waitForRequestSlot(): Promise<void> {
  let release!: () => void;
  const previous = requestStartQueue;
  requestStartQueue = new Promise<void>(resolve => { release = resolve; });
  await previous;
  try {
    const elapsed = Date.now() - lastReq;
    if (elapsed < MIN_MS) await new Promise(resolve => setTimeout(resolve, MIN_MS - elapsed));
    lastReq = Date.now();
  } finally {
    release();
  }
}

const MAX_IN_FLIGHT_REQUESTS = 8;
let inFlightRequests = 0;
const inFlightWaiters: Array<() => void> = [];
async function acquireInFlightSlot(): Promise<void> {
  if (inFlightRequests < MAX_IN_FLIGHT_REQUESTS) {
    inFlightRequests++;
    return;
  }
  await new Promise<void>(resolve => inFlightWaiters.push(resolve));
}
function releaseInFlightSlot(): void {
  const next = inFlightWaiters.shift();
  if (next) next();
  else inFlightRequests = Math.max(0, inFlightRequests - 1);
}

async function rateFetch(url: string, opts?: RequestInit, timeoutMs = 6000, maxAttempts = 2): Promise<Response> {
  // Never automatically retry private POSTs: a timed-out exchange order may
  // already have been accepted by the exchange. OHLC callers can also opt out
  // of retries so a pair-level circuit breaker can fail fast during outages.
  const retryable = (opts?.method ?? "GET").toUpperCase() === "GET";
  const attempts = retryable ? Math.max(1, maxAttempts) : 1;
  for (let attempt = 0; attempt < attempts; attempt++) {
    await acquireInFlightSlot();
    try {
      await waitForRequestSlot();
      const res = await fetch(url, {
        ...opts,
        // Build a fresh timeout for each attempt; an aborted first attempt must
        // not cause the retry to fail immediately using the same signal.
        signal: opts?.signal ?? AbortSignal.timeout(timeoutMs),
      });
      if (retryable && res.status === 429 && attempt + 1 < attempts) {
        console.warn("[KRAKEN] HTTP 429; retrying once after backoff");
        await new Promise(resolve => setTimeout(resolve, 1000));
        continue;
      }
      return res;
    } catch (error) {
      const name = (error as { name?: string })?.name;
      if (retryable && attempt + 1 < attempts && (name === "TimeoutError" || name === "AbortError")) {
        console.warn(`[KRAKEN] ${name}; retrying request once`);
        await new Promise(resolve => setTimeout(resolve, 250));
        continue;
      }
      throw error;
    } finally {
      releaseInFlightSlot();
    }
  }
  throw new Error(`Kraken request failed after ${attempts} attempt(s)`);
}

const OHLC_MAX_CONSECUTIVE_FAILURES = 3;
const OHLC_CIRCUIT_COOLDOWN_MS = 60_000;
const ohlcFailureState = new Map<string, { failures: number; openedAt?: number }>();

export function markKrakenOhlcPairSuccess(pair: string): void {
  // Reset only after all requested intervals for the pair succeeded.
  ohlcFailureState.delete(pair);
}

export async function getCandles(pair: string, interval: number = 60, since?: number): Promise<Candle[]> {
  const failureState = ohlcFailureState.get(pair);
  if (failureState && failureState.failures >= OHLC_MAX_CONSECUTIVE_FAILURES) {
    if (failureState.openedAt && Date.now() - failureState.openedAt < OHLC_CIRCUIT_COOLDOWN_MS) {
      throw new Error(`Kraken OHLC circuit open for ${pair} after ${failureState.failures} consecutive failures`);
    }
    // Permit a fresh attempt after the short cooldown rather than leaving the
    // pair disabled for the lifetime of a warm serverless instance.
    ohlcFailureState.delete(pair);
    console.warn(`[KRAKEN] OHLC circuit half-open for ${pair}; allowing a fresh request`);
  }

  try {
    const defaultSince = Math.floor((Date.now() - 90 * 24 * 60 * 60 * 1000) / 1000);
    const url = new URL(`${KRAKEN_API_URL}/0/public/OHLC`);
    url.searchParams.set("pair", pair);
    url.searchParams.set("interval", String(interval));
    url.searchParams.set("since", String(since ?? defaultSince));
    // Hard 4s timeout and no per-request retry. The route batches three
    // intervals per pair and the pair-level breaker caps repeated failures.
    const res = await rateFetch(url.toString(), undefined, 4000, 1);
    if (!res.ok) throw new Error(`Kraken OHLC HTTP ${res.status}`);
    const data = await res.json();
    if (data.error?.length > 0) throw new Error(`Kraken OHLC error: ${data.error.join(", ")}`);
    const key = Object.keys(data.result).find(k => k !== "last");
    if (!key) throw new Error("No OHLC data");
    const raw = data.result[key];
    if (!Array.isArray(raw)) throw new Error(`OHLC not array: ${typeof raw}`);

    const intervalMs = interval * 60 * 1000;
    const now = Date.now();
    if (raw.length > 0) {
      const lastCandleTime = raw[raw.length - 1][0] * 1000;
      if (lastCandleTime + intervalMs > now) raw.pop();
    }

    const candles = raw.map((c: any) => ({
      timestamp: c[0] * 1000,
      open: parseFloat(c[1]),
      high: parseFloat(c[2]),
      low: parseFloat(c[3]),
      close: parseFloat(c[4]),
      volume: parseFloat(c[6]),
    }));
    return candles;
  } catch (error) {
    const failures = (ohlcFailureState.get(pair)?.failures ?? 0) + 1;
    const openedAt = failures >= OHLC_MAX_CONSECUTIVE_FAILURES ? Date.now() : undefined;
    ohlcFailureState.set(pair, { failures, openedAt });
    console.error(`[KRAKEN] OHLC ${pair} failure ${failures}/${OHLC_MAX_CONSECUTIVE_FAILURES}: ${String(error)}`);
    throw error;
  }
}

export async function getCurrentPrice(pair: string): Promise<number> {
  const url = `${KRAKEN_API_URL}/0/public/Ticker?pair=${encodeURIComponent(pair)}`;
  const res = await rateFetch(url);
  if (!res.ok) throw new Error(`Kraken Ticker HTTP ${res.status}`);
  const data = await res.json();
  if (data.error?.length > 0) throw new Error(`Kraken Ticker error: ${data.error.join(", ")}`);
  const key = Object.keys(data.result)[0];
  return parseFloat(data.result[key].c[0]);
}

export function krakenPairFormat(pair: string): string {
  const map: Record<string, string> = {
    "BTC/USD": "XBTUSD",
    "ETH/USD": "ETHUSD",
    "SOL/USD": "SOLUSD",
    "HYPE/USD": "HYPEUSD",
    "DOGE/USD": "DOGEUSD",
    "LINK/USD": "LINKUSD",
    "LIGHTER/USD": "LIGHTERUSD",
    "VIRTUAL/USD": "VIRTUALUSD",
    "ZEC/USD": "ZECUSD",
  };
  return map[pair] || pair.replace("/", "");
}

export function aggregateTo1D(candles4h: Candle[]): Candle[] {
  if (!candles4h?.length) return [];
  const sorted = [...candles4h].sort((a, b) => a.timestamp - b.timestamp);
  const groups = new Map<string, Candle[]>();
  for (const c of sorted) {
    const key = new Date(c.timestamp).toISOString().split("T")[0];
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(c);
  }
  const daily: Candle[] = [];
  for (const [, bars] of groups) {
    if (!bars.length) continue;
    daily.push({
      timestamp: bars[0].timestamp,
      open: bars[0].open,
      high: Math.max(...bars.map(b => b.high)),
      low: Math.min(...bars.map(b => b.low)),
      close: bars[bars.length - 1].close,
      volume: bars.reduce((s, b) => s + b.volume, 0),
    });
  }
  return daily.sort((a, b) => a.timestamp - b.timestamp);
}

// Kraken Futures private API
const KRAKEN_FUTURES_URL = "https://futures.kraken.com/derivatives/api/v3";

function futuresAuthent(endpointPath:string, postData:string, nonce:string, secret:string):string {
  const crypto = require("crypto");
  const encoded = postData;
  const sha = crypto.createHash("sha256").update(encoded + nonce + endpointPath).digest();
  return crypto.createHmac("sha512", Buffer.from(secret, "base64")).update(sha).digest("base64");
}

async function futuresPrivatePost(path:string, params:Record<string,string|number|boolean>):Promise<any> {
  const apiKey=process.env.KRAKEN_FUTURES_API_KEY;
  const secret=process.env.KRAKEN_FUTURES_API_SECRET;
  if(!apiKey||!secret) throw new Error("Kraken Futures API credentials are not configured");
  const nonce=String(Date.now());
  const postData=new URLSearchParams(Object.entries(params).map(([k,v])=>[k,String(v)])).toString();
  const endpointPath=path.replace("/derivatives","");
  const res=await rateFetch(KRAKEN_FUTURES_URL+path,{
    method:"POST",
    headers:{
      "APIKey":apiKey,
      "Authent":futuresAuthent(endpointPath,postData,nonce,secret),
      "Nonce":nonce,
      "Content-Type":"application/x-www-form-urlencoded",
      "Accept":"application/json",
    },
    body:postData,
  });
  if(!res.ok) throw new Error(`Kraken Futures HTTP ${res.status}`);
  const data=await res.json();
  if(data?.result==="error"||data?.error) throw new Error(`Kraken Futures order error: ${data.error||JSON.stringify(data)}`);
  return data;
}

async function futuresPrivateGet(path:string):Promise<any> {
  const apiKey=process.env.KRAKEN_FUTURES_API_KEY;
  const secret=process.env.KRAKEN_FUTURES_API_SECRET;
  if(!apiKey||!secret) throw new Error("Kraken Futures API credentials are not configured");
  const nonce=String(Date.now());
  const endpointPath=path.replace("/derivatives","");
  const postData="";
  const res=await rateFetch(KRAKEN_FUTURES_URL+path,{
    method:"GET",
    headers:{
      "APIKey":apiKey,
      "Authent":futuresAuthent(endpointPath,postData,nonce,secret),
      "Nonce":nonce,
      "Accept":"application/json",
    },
  });
  if(!res.ok) throw new Error(`Kraken Futures HTTP ${res.status}`);
  const data=await res.json();
  if(data?.result==="error"||data?.error) throw new Error(`Kraken Futures error: ${data.error||JSON.stringify(data)}`);
  return data;
}

export function isExchangeSyncConfigured():boolean {
  return Boolean(process.env.KRAKEN_FUTURES_API_KEY && process.env.KRAKEN_FUTURES_API_SECRET);
}

export interface FuturesPosition {
  symbol:string;
  side:"LONG"|"SHORT";
  size:number;
  entryPrice:number;
}

export async function getFuturesPositions():Promise<FuturesPosition[]> {
  const data=await futuresPrivateGet("/openpositions");
  if(!Array.isArray(data?.openPositions)) {
    throw new Error("Kraken Futures response missing openPositions array");
  }
  return data.openPositions.map((p:any)=>({
    symbol:String(p.symbol||"").toUpperCase(),
    side:String(p.side||"").toLowerCase()==="long"?"LONG":"SHORT",
    size:Number(p.size||0),
    entryPrice:Number(p.price||0),
  })).filter((p:FuturesPosition)=>p.symbol&&Number.isFinite(p.size)&&p.size>0);
}

// Compatibility name retained for callers during the migration; it now reads Futures, never Spot.
export async function getExchangePositions():Promise<FuturesPosition[]> {
  return getFuturesPositions();
}
export async function placeFuturesReduceOnlyMarketOrder(pair:string,direction:"LONG"|"SHORT",size:number):Promise<{orderId?:string;symbol:string;requestedSize:number;remainingSize:number}> {
  if(!Number.isFinite(size)||size<0) throw new Error("Invalid Futures order size");
  const positions=await getFuturesPositions();
  const expectedSide=direction==="LONG"?"LONG":"SHORT";
  const position=positions.find(p=>pairFromFuturesSymbolForOrder(p.symbol)===pair&&p.side===expectedSide);
  if(!position) throw new Error(`No Kraken Futures ${direction} position found for ${pair}`);
  const closeSide=direction==="LONG"?"sell":"buy";
  const requested=size===0?position.size:Math.min(size,position.size);
  const data=await futuresPrivatePost("/sendorder",{orderType:"mkt",symbol:position.symbol,side:closeSide,size:requested,reduceOnly:true});
  const orderId=data?.sendStatus?.order_id;
  let remaining=position.size;
  for(let i=0;i<8;i++){
    await new Promise(r=>setTimeout(r,750));
    const after=await getFuturesPositions();
    const current=after.find(p=>p.symbol===position.symbol&&p.side===expectedSide);
    remaining=current?.size||0;
    if(remaining<=Math.max(0.00000001,position.size-requested+0.00000001)) break;
  }
  if(remaining>Math.max(0.00000001,position.size-requested+0.00000001)){
    throw new Error(`Kraken Futures order accepted but position size did not confirm: ${position.size} -> ${remaining}`);
  }
  return {orderId,symbol:position.symbol,requestedSize:requested,remainingSize:remaining};
}

export async function moveFuturesStopToBreakeven(pair:string,direction:"LONG"|"SHORT",size:number,stopPrice:number):Promise<{symbol:string;stopOrderId?:string}> {
  if(!Number.isFinite(size)||size<=0) throw new Error("Invalid remaining Futures position size");
  if(!Number.isFinite(stopPrice)||stopPrice<=0) throw new Error("Invalid breakeven stop price");
  const positions=await getFuturesPositions();
  const position=positions.find(p=>pairFromFuturesSymbolForOrder(p.symbol)===pair&&p.side===direction);
  if(!position) throw new Error(`No Kraken Futures ${direction} position found for breakeven stop`);
  const ordersData=await futuresPrivateGet("/openorders");
  const orders=Array.isArray(ordersData?.openOrders)?ordersData.openOrders:[];
  const stopSide=direction==="LONG"?"sell":"buy";
  for(const order of orders){
    if(String(order.symbol||"").toUpperCase()!==position.symbol.toUpperCase()) continue;
    if(String(order.side||"").toLowerCase()!==stopSide) continue;
    if(order.reduceOnly!==true) continue;
    if(!["stp","stop","stop_loss"].includes(String(order.orderType||"").toLowerCase())) continue;
    const orderId=order.order_id||order.orderId;
    if(orderId){
      await futuresPrivatePost("/cancelorder",{order_id:String(orderId)});
    }
  }
  const data=await futuresPrivatePost("/sendorder",{
    orderType:"stp",
    symbol:position.symbol,
    side:stopSide,
    size,
    stopPrice,
    triggerSignal:"mark",
    reduceOnly:true,
  });
  const status=String(data?.sendStatus?.status||"");
  if(status!=="placed"&&status!=="filled") throw new Error(`Breakeven stop was not accepted by Kraken Futures: ${status||"unknown"}`);
  return {symbol:position.symbol,stopOrderId:data?.sendStatus?.order_id};
}

function pairFromFuturesSymbolForOrder(symbol:string):string|undefined {
  const s=symbol.toUpperCase().replace(/^(PI|PF)_/,"").replace(/[^A-Z0-9]/g,"");
  const map:Record<string,string>={XBTUSD:"BTC",ETHUSD:"ETH",SOLUSD:"SOL",HYPEUSD:"HYPE",DOGEUSD:"DOGE",LINKUSD:"LINK",VIRTUALUSD:"VIRTUAL",ZECUSD:"ZEC"};
  return map[s];
}
