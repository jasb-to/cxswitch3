import sys

import pandas as pd
import requests
from chronos import Chronos3Pipeline

KRAKEN_URL = "https://api.kraken.com/0/public/OHLC"
MODEL_ID = "amazon/chronos-3-mini"


def main() -> None:
    response = requests.get(
        KRAKEN_URL,
        params={"pair": "XBTUSD", "interval": 240},
        timeout=30,
    )
    response.raise_for_status()
    payload = response.json()
    if payload.get("error"):
        raise RuntimeError(f"Kraken returned errors: {payload['error']}")

    result = payload.get("result", {})
    candle_key = next((key for key in result if key != "last"), None)
    if not candle_key:
        raise RuntimeError("Kraken returned no OHLC candle series.")

    # Kraken's final row is the currently-forming candle; exclude it.
    candles = result[candle_key][:-1][-180:]
    if len(candles) < 80:
        raise RuntimeError(f"Not enough completed 4H candles: {len(candles)}")

    # Chronos normalizes timestamps through a NumPy int64 view. Use
    # timezone-naive UTC timestamps to avoid object-array conversion.
    context = pd.DataFrame(
        {
            "item_id": ["BTCUSD"] * len(candles),
            "timestamp": pd.to_datetime(
                [int(row[0]) for row in candles], unit="s", utc=True
            ).tz_localize(None),
            "target": [float(row[4]) for row in candles],
        }
    )
    latest_close = float(context["target"].iloc[-1])

    print(f"Loading public model weights: {MODEL_ID}")
    pipeline = Chronos3Pipeline.from_pretrained(MODEL_ID, device_map="cpu")
    forecast = pipeline.predict_df(
        context,
        prediction_length=6,
        quantile_levels=[0.1, 0.5, 0.9],
        id_column="item_id",
        timestamp_column="timestamp",
        target="target",
    )

    print("MODEL_INFERENCE_SUCCESS")
    print(f"Model: {MODEL_ID}")
    print(f"Input: {len(context)} completed Kraken 4H candles")
    print(f"Latest completed close: {latest_close}")
    print("Six-step (24-hour) probabilistic forecast:")
    print(forecast.tail(6).to_json(orient="records", date_format="iso"))
    print(
        "NOTE: This is a forecasting smoke test only. "
        "It is not a V29 assessment or a trading recommendation."
    )


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print(f"MODEL_INFERENCE_FAILED: {exc}", file=sys.stderr)
        raise
