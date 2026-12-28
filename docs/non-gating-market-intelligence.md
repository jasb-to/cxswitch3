# CX Switch non-gating market intelligence

This layer is observational only. It MUST NOT suppress, delay, resize, approve, reject, or otherwise alter any V29 signal or its entry/stop/target calculations.

## Global context
- CoinGecko global endpoint supplies BTC dominance, USDT dominance, total market capitalisation and 24h total market-cap change.
- TOTAL2 is derived as total market cap less BTC market cap.
- TOTAL3 is derived as total market cap less BTC and ETH market caps.
- BTC.D alone is never interpreted as bearish or bullish. USDT.D and aggregate market-cap movement are considered alongside it.
- Dominance scan-to-scan deltas compare the previous persisted market snapshot and are explicitly labelled as such, not as 24h changes.
- If the macro feed fails, fields are unavailable and the V29 path continues unchanged.

## Asset context
- Completed daily direction remains the existing V29 direction.
- A separate developing daily EMA assessment replaces the latest aggregated daily close with the current ticker price. It is context only and never replaces the completed-candle V29 direction.
- 4H momentum, EMA positioning, recent lower highs/lower lows and BTC 4H momentum inform a descriptive bounce assessment.
- Countertrend bounce and weakening labels are warnings/context, never gates.

## Scope boundaries
- No strategy.ts edits.
- No changes to signal generation, signal validity, stop/target, position management, or order execution.
- No production deployment in this change.
