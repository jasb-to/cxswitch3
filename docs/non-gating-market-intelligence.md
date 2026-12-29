# CX Switch non-gating market intelligence

This layer is deterministic, observational context. It MUST NOT suppress, delay, resize, approve, reject, or otherwise alter any V29 signal or its entry/stop/target calculations. It does not call an AI model.

## Global context
- CoinGecko global endpoint supplies BTC dominance, USDT dominance, total market capitalisation and 24h total market-cap change.
- TOTAL2 is derived as total market cap less BTC market cap.
- TOTAL3 is derived as total market cap less BTC and ETH market caps.
- BTC.D alone is never interpreted as bearish or bullish. USDT.D and aggregate market-cap movement are considered alongside it.
- Dominance scan-to-scan deltas compare the previous persisted market snapshot and are explicitly labelled as scan changes, not 24h changes.
- If the macro feed fails, fields are unavailable and the V29 path continues unchanged.

## Asset context
- Completed daily direction remains the existing V29 direction.
- Developing daily EMA context only uses UTC days containing all six closed 4H candles; incomplete daily candles are excluded.
- 4H momentum and EMA positioning are descriptive measurements, not trade conditions.
- Latest closed 4H candle direction and close location show where price finished within its high/low range.
- Relative volume compares the latest closed 4H candle with the average of the preceding 20 closed 4H candles; it remains unavailable until at least 10 prior volume observations exist.
- A liquidity sweep is explicitly defined as a latest-candle break and reclaim/rejection of the preceding 20-candle range high or low. It is a simple proxy, not order-book or exchange-wide liquidity data.
- Nearest confirmed 4H swing support/resistance and distance from current price are recorded when available.
- BTC 4H momentum and lower-high/lower-low structure are included as wider-market price context.
- Countertrend bounce and weakening labels are descriptive warnings only.

## Forward evaluation
- Each new ENTRY_1 stores the market-context snapshot with its signal history record.
- Telegram ENTRY_1 alerts include a short market-context summary labelled advisory only.
- Dashboard market cards display the global and per-asset context summary.
- Context fields should be compared with later trade outcomes over a meaningful forward sample before considering any strategy change.

## Scope boundaries
- No strategy.ts edits.
- No changes to signal generation, signal validity, stop/target, position management, or order execution.
- JARVIS review and market context cannot veto or delay V29.
- Missing or stale advisory data must never block the V29 path.
- No production deployment in this change.
