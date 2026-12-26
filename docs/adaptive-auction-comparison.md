# Adaptive Auction Intelligence comparison

## What this run compares

One unified historical experiment reports:
- Each of the ten existing adaptive strategy families, unchanged, evaluated on closed 4H candles.
- The same ten candidate streams after a separate auction-confirmation overlay.
- Auction Intelligence as a standalone candidate stream.
- An all-ten aggregate before and after the overlay.

This is a comparison, not a production integration. It does not call the live scanner, write Redis/Supabase state, send alerts, modify trade records, or touch V29/Chronos.

## Data

- Binance public spot 1H klines, up to 365 days, paginated by `startTime`.
- 4H and 1D candles are aggregated from the same 1H history, so the three timeframes share one venue and clock.
- Binance's hourly `takerBuyBaseVolume` is used with total base volume to measure hourly taker-buy minus taker-sell delta.
- Markets are the existing CX Switch symbol list. Unavailable symbols or insufficient histories are reported as skipped. The longest continuous 1H run is selected; gaps are not treated as adjacent candles. The backtest independently rejects non-contiguous input.
- Binance spot is not the same venue as the Kraken feed used by the live adaptive scanner. Venue basis, liquidity and market coverage can differ.

## Auction overlay

1. **1D bias:** completed daily candles; EMA21/EMA50 alignment and daily close determine LONG, SHORT or neutral.
2. **4H auction location:** prior 48 completed 4H candles; a 32-bin typical-price volume allocation estimates POC, VAH, VAL and low-volume nodes.
3. **1H pressure:** last three completed hourly bars; taker-buy volume minus taker-sell volume provides an aggregated aggressor-side delta measure.
4. **Absorption proxy:** elevated hourly volume plus a small candle body and dominant rejection wick. This is a candle-level proxy, not order-book queue absorption.
5. A baseline candidate is auction-confirmed only when daily bias, 4H profile location and 1H pressure/absorption evidence align. The overlay never creates, edits or suppresses a V29 signal.

The profile is an approximation: OHLCV candles do not reveal the distribution of individual trades across every price level. Binance hourly taker-buy volume gives an aggregated aggressor-side delta at the 1H level, but it is not a full footprint chart, tick-by-tick tape or historical order book.

## Execution and validation

- Signal at 4H close; entry at the next 4H open.
- 5 bps adverse slippage per side.
- 6 bps fee per side.
- Stop distance 1.25 ATR; target 1.5R; maximum 30 4H bars.
- Gaps are filled at the opening price with adverse slippage.
- If stop and target both occur inside one OHLC bar, stop is assumed first.
- Each market uses chronological 60% development, 20% four sequential forward folds and 20% untouched holdout. Trades cannot cross a partition boundary.
- Each strategy has its own paper stream per market, with at most one open position at a time. A new candidate is ignored until the previous trade in that same stream exits. The baseline and auction-filtered comparisons each maintain their own independent stream.
- PASS requires at least 30 forward-fold trades, at least five in each fold, at least ten holdout trades, and positive net expectancy plus profit factor above 1 in every fold and holdout.

Different strategy streams can still overlap with one another. The all-ten aggregate pools observations across strategies and markets; it is not a capital-weighted portfolio. Similar strategies may emit correlated candidates; those are not independent votes. Per-market breakdowns are included to expose whether pooled results are dominated by a few markets. The aggregate must not be interpreted as a deployable portfolio return.

## Interpretation

A PASS is only a research gate. It does not mark any strategy as validated, unlock advisory mode, enable notifications, or authorize execution. Review sample size, market coverage, data venue, costs, correlation and robustness before considering any further step.

The final validation is intended to be run once after the methodology and tests are frozen. The GitHub Actions run uploads `adaptive-comparison-report.json` as the artifact `adaptive-auction-comparison-report`.
