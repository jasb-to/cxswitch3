import json
import os
import sys
import time
import uuid
from datetime import datetime, timezone

import numpy as np
import pandas as pd
import requests
from chronos import Chronos3Pipeline

MODEL_ID = "amazon/chronos-3-mini"
SUPABASE_URL = os.environ["SUPABASE_URL"].rstrip("/")
SUPABASE_KEY = os.environ["SUPABASE_SERVICE_ROLE_KEY"]
SYMBOLS = ["BTC", "DOGE", "ETH", "HYPE", "LIGHTER", "LINK", "NEAR", "SOL", "SUI", "VIRTUAL", "ZEC"]
KRAKEN_PAIRS = {
    "BTC": "XBTUSD", "DOGE": "DOGEUSD", "ETH": "ETHUSD",
    "HYPE": "HYPEUSD", "LIGHTER": "LIGHTERUSD", "LINK": "LINKUSD",
    "NEAR": "NEARUSD", "SOL": "SOLUSD", "SUI": "SUIUSD",
    "VIRTUAL": "VIRTUALUSD", "ZEC": "ZECUSD",
}
HEADERS = {
    "apikey": SUPABASE_KEY,
    "Authorization": f"Bearer {SUPABASE_KEY}",
    "Content-Type": "application/json",
    "Accept": "application/json",
}
HTTP = requests.Session()


def supabase_get(key):
    response = HTTP.get(
        f"{SUPABASE_URL}/rest/v1/cxswitch_kv",
        params={"select": "value,updated_at", "key": f"eq.{key}", "limit": "1"},
        headers=HEADERS, timeout=20,
    )
    response.raise_for_status()
    rows = response.json()
    return rows[0] if rows else None


def fetch_candles(symbol):
    response = HTTP.get(
        "https://api.kraken.com/0/public/OHLC",
        params={"pair": KRAKEN_PAIRS[symbol], "interval": 240},
        timeout=20,
    )
    response.raise_for_status()
    payload = response.json()
    if payload.get("error"):
        raise RuntimeError("; ".join(payload["error"]))
    result = payload.get("result", {})
    key = next((item for item in result if item != "last"), None)
    if not key:
        raise RuntimeError("No OHLC series in Kraken response")
    # Kraken includes the current, incomplete candle as the final row.
    rows = result[key][:-1][-180:]
    if len(rows) < 80:
        raise RuntimeError(f"Only {len(rows)} completed 4H candles")
    timestamps = [int(row[0]) for row in rows]
    closes = [float(row[4]) for row in rows]
    if not all(np.isfinite(x) and x > 0 for x in closes):
        raise RuntimeError("Invalid close in candle series")
    return timestamps, closes


def get_direction(value):
    text = str(value or "").upper()
    if text in ("LONG", "SHORT"):
        return text
    return None


def assess(symbol, market, active, latest_close, forecast_rows, close_series, correlations):
    final = forecast_rows[-1]
    median = float(final["0.5"])
    p10 = float(final["0.1"])
    p90 = float(final["0.9"])
    move_pct = (median / latest_close - 1.0) * 100.0
    model_bias = "LONG" if move_pct >= 0.25 else "SHORT" if move_pct <= -0.25 else "NEUTRAL"

    signal_direction = get_direction(active.get("direction"))
    if not signal_direction and str(market.get("strategyStatus") or "").upper().startswith("FIRED"):
        signal_direction = get_direction(market.get("entry1Direction"))
    daily_direction = get_direction(market.get("dailyDirection"))
    k = market.get("stochK4h", market.get("stochK"))
    previous_k = market.get("stochK4hPrev")
    momentum = "UNAVAILABLE"
    if signal_direction and isinstance(k, (int, float)) and isinstance(previous_k, (int, float)):
        rising = float(k) > float(previous_k)
        momentum = "ALIGNED" if (signal_direction == "LONG" and rising and float(k) < 80) or (signal_direction == "SHORT" and not rising and float(k) > 20) else "DIVERGING"

    price = float(market.get("currentPrice") or market.get("price") or latest_close)
    atr = market.get("atr4h")
    atr_pct = float(atr) / price * 100 if isinstance(atr, (int, float)) and price > 0 else None
    volatility = "HIGH" if atr_pct is not None and atr_pct >= 2.0 else "NORMAL" if atr_pct is not None else "UNAVAILABLE"

    recent_move = (close_series[-1] / close_series[-6] - 1.0) * 100.0 if len(close_series) >= 6 else None
    extended = bool(
        recent_move is not None and abs(recent_move) >= 5.0
        or isinstance(k, (int, float)) and (float(k) >= 95 or float(k) <= 5)
    )
    aligned = signal_direction is not None and model_bias == signal_direction
    trend_outlook = "CONTINUATION" if daily_direction and model_bias == daily_direction else "REVERSAL_RISK" if daily_direction and model_bias not in ("NEUTRAL", daily_direction) else "NEUTRAL_OR_UNCLEAR"
    correlated = correlations.get(symbol, [])
    summary = (
        f"Chronos median forecast is {move_pct:+.2f}% over 24h ({model_bias}). "
        f"Daily V29 context is {daily_direction or 'unavailable'}; "
        f"4H momentum is {momentum.lower()}. Volatility is {volatility.lower()}"
        + (" and price is extended." if extended else ".")
    )
    return {
        "model_bias": model_bias,
        "forecast_move_pct": round(move_pct, 4),
        "forecast_range_pct": round((p90 - p10) / latest_close * 100.0, 4),
        "signal_direction": signal_direction,
        "daily_direction": daily_direction,
        "trend_outlook": trend_outlook,
        "forecast_signal_alignment": "ALIGNED" if aligned else "DISAGREES" if signal_direction else "NO_ACTIVE_SIGNAL",
        "momentum_agreement": momentum,
        "atr_pct": round(atr_pct, 4) if atr_pct is not None else None,
        "volatility": volatility,
        "recent_5_candle_move_pct": round(recent_move, 4) if recent_move is not None else None,
        "price_extended": extended,
        "correlated_assets": correlated,
        "summary": summary,
        "caveat": "Forecast and rule-based context only; not a trade instruction. V29 remains authoritative and unchanged.",
    }


def evaluate_matured_forecasts(candle_data):
    cutoff = datetime.now(timezone.utc).timestamp() - 24 * 60 * 60
    response = HTTP.get(
        f"{SUPABASE_URL}/rest/v1/hf_intelligence_history",
        params={
            "select": "id,symbol,observed_at,forecast_quantiles,forecast_median",
            "evaluated_at": "is.null",
            "observed_at": f"lt.{datetime.fromtimestamp(cutoff, timezone.utc).isoformat()}",
            "limit": "500",
        },
        headers=HEADERS, timeout=20,
    )
    response.raise_for_status()
    pending = response.json()
    evaluated = 0
    for row in pending:
        symbol = row["symbol"]
        if symbol not in candle_data:
            continue
        steps = (row.get("forecast_quantiles") or {}).get("steps") or []
        if not steps:
            continue
        target_time = pd.Timestamp(steps[-1]["timestamp"]).timestamp()
        timestamps, closes = candle_data[symbol]
        candidates = [(ts, close) for ts, close in zip(timestamps, closes) if ts >= target_time]
        if not candidates:
            continue
        actual_timestamp, actual_close = candidates[0]
        initial_close = float((row.get("forecast_quantiles") or {}).get("latest_completed_close") or 0)
        forecast_median = float(row.get("forecast_median") or steps[-1]["p50"])
        if initial_close <= 0 or actual_close <= 0:
            continue
        predicted_delta = forecast_median / initial_close - 1.0
        actual_delta = actual_close / initial_close - 1.0
        predicted_direction = "LONG" if predicted_delta > 0 else "SHORT" if predicted_delta < 0 else "FLAT"
        actual_direction = "LONG" if actual_delta > 0 else "SHORT" if actual_delta < 0 else "FLAT"
        error_pct = (forecast_median / actual_close - 1.0) * 100.0
        evaluation = {
            "target_timestamp": steps[-1]["timestamp"],
            "actual_timestamp": datetime.fromtimestamp(actual_timestamp, timezone.utc).isoformat(),
            "initial_close": initial_close,
            "forecast_median": forecast_median,
            "actual_close": actual_close,
            "predicted_direction": predicted_direction,
            "actual_direction": actual_direction,
            "absolute_error_pct": round(abs(error_pct), 5),
            "direction_hit": predicted_direction == actual_direction,
        }
        update = HTTP.patch(
            f"{SUPABASE_URL}/rest/v1/hf_intelligence_history",
            params={"id": f"eq.{row['id']}"},
            headers={**HEADERS, "Prefer": "return=minimal"},
            json={
                "evaluated_at": datetime.now(timezone.utc).isoformat(),
                "actual_close": actual_close,
                "forecast_error_pct": round(error_pct, 6),
                "direction_hit": predicted_direction == actual_direction,
                "evaluation": evaluation,
            },
            timeout=20,
        )
        update.raise_for_status()
        evaluated += 1
    print(f"FORECAST_FEEDBACK_EVALUATED count={evaluated}")



def main():
    market_row = supabase_get("cxswitch:market")
    if not market_row or not isinstance(market_row.get("value"), list):
        raise RuntimeError("Missing or invalid cxswitch:market KV snapshot")
    market_rows = {row.get("pair"): row for row in market_row["value"] if isinstance(row, dict) and row.get("pair")}
    active_row = supabase_get("cxswitch:active_signals")
    active_rows = active_row.get("value", []) if active_row else []
    active_by_symbol = {row.get("pair"): row for row in active_rows if isinstance(row, dict) and row.get("pair")}

    candle_data = {}
    failures = {}
    for symbol in SYMBOLS:
        try:
            timestamps, closes = fetch_candles(symbol)
            candle_data[symbol] = (timestamps, closes)
            time.sleep(0.26)  # Respect Kraken's public OHLC request pacing.
        except Exception as exc:
            failures[symbol] = str(exc)

    if not candle_data:
        raise RuntimeError(f"No supported markets returned completed candles: {failures}")
    evaluate_matured_forecasts(candle_data)

    returns = {}
    for symbol, (_, closes) in candle_data.items():
        returns[symbol] = np.diff(np.log(np.asarray(closes, dtype=float)))
    correlations = {symbol: [] for symbol in candle_data}
    for left in candle_data:
        for right in candle_data:
            if left >= right:
                continue
            a, b = returns[left], returns[right]
            n = min(len(a), len(b))
            if n >= 30:
                corr = float(np.corrcoef(a[-n:], b[-n:])[0, 1])
                if np.isfinite(corr) and abs(corr) >= 0.75:
                    correlations[left].append({"symbol": right, "correlation": round(corr, 3)})
                    correlations[right].append({"symbol": left, "correlation": round(corr, 3)})

    context_rows = []
    for symbol, (timestamps, closes) in candle_data.items():
        for timestamp, close in zip(timestamps, closes):
            context_rows.append({
                "item_id": symbol,
                "timestamp": datetime.fromtimestamp(timestamp, timezone.utc).replace(tzinfo=None),
                "target": close,
            })
    context = pd.DataFrame(context_rows)
    print(f"Loading {MODEL_ID}; forecasting {len(candle_data)} symbols on CPU")
    pipeline = Chronos3Pipeline.from_pretrained(MODEL_ID, device_map="cpu")
    forecasts = pipeline.predict_df(
        context,
        prediction_length=6,
        quantile_levels=[0.1, 0.5, 0.9],
        id_column="item_id",
        timestamp_column="timestamp",
        target="target",
    )

    run_id = str(uuid.uuid4())
    observed_at = datetime.now(timezone.utc).isoformat()
    records = []
    for symbol in candle_data:
        subset = forecasts[forecasts["item_id"] == symbol].tail(6)
        forecast_rows = []
        for row in subset.to_dict(orient="records"):
            forecast_rows.append({
                "timestamp": pd.Timestamp(row["timestamp"]).isoformat(),
                "p10": float(row["0.1"]),
                "p50": float(row["0.5"]),
                "p90": float(row["0.9"]),
            })
        latest_close = candle_data[symbol][1][-1]
        assessment = assess(
            symbol, market_rows.get(symbol, {}), active_by_symbol.get(symbol, {}),
            latest_close, [{"0.1": x["p10"], "0.5": x["p50"], "0.9": x["p90"]} for x in forecast_rows],
            candle_data[symbol][1], correlations,
        )
        records.append({
            "run_id": run_id,
            "symbol": symbol,
            "timeframe": "4h",
            "observed_at": observed_at,
            "source_snapshot_at": market_row.get("updated_at"),
            "signal_direction": assessment["signal_direction"],
            "signal_status": active_by_symbol.get(symbol, {}).get("status") or market_rows.get(symbol, {}).get("strategyStatus"),
            "forecast_horizon": 6,
            "forecast_quantiles": {
                "latest_completed_close": latest_close,
                "steps": forecast_rows,
            },
            "forecast_median": forecast_rows[-1]["p50"],
            "assessment": assessment,
            "model_id": MODEL_ID,
            "model_version": "chronos-forecasting-3.0.0",
        })

    response = HTTP.post(
        f"{SUPABASE_URL}/rest/v1/hf_intelligence_history",
        headers={**HEADERS, "Prefer": "return=minimal"},
        json=records,
        timeout=30,
    )
    response.raise_for_status()
    print(f"HF_INTELLIGENCE_WRITE_SUCCESS run_id={run_id} records={len(records)}")
    for row in records:
        print(f"{row['symbol']}: {row['assessment']['summary']}")
    if failures:
        print("MARKETS_SKIPPED=" + json.dumps(failures, sort_keys=True))
    print("No V29 signals, trades, stops, alerts, or strategy state were modified.")


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print(f"HF_INTELLIGENCE_FAILED: {exc}", file=sys.stderr)
        raise
