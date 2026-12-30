# CX Switch V30 — Auction Intelligence

## Purpose

V30 is a new, standalone research system built around Auction Intelligence only. The final comparison remains frozen as its evidence baseline:

- Holdout average net result: **+0.103R**
- Holdout profit factor: **1.19**
- Forward-fold trades: **194**
- Untouched holdout trades: **166**
- All four sequential forward folds were positive.

This is a promising pooled result, not proof of a durable edge. Individual market samples were too small to pass independently and market outcomes were mixed. The result must not be re-labelled as a production or live-trading validation.

## Boundaries

- V29 remains unchanged and authoritative.
- V30 has its own namespace, evaluator, paper lifecycle, UI and schedule.
- No imports from V29 strategy, cron, trade history, alert or reset code.
- No dependency on the ten-family adaptive evaluator or Chronos.
- No exchange orders, automatic execution, Telegram notifications or advisory eligibility.
- Research and paper tracking only until new prospective evidence is sufficient.
- Free CPU-only infrastructure and public market data only.

## Auction model

- **1D:** completed-candle directional bias using EMA21/EMA50 alignment.
- **4H:** prior 48 completed candles build a 32-bin typical-price volume distribution proxy, estimating POC, VAH, VAL and low-volume nodes.
- **1H:** last three completed hourly candles estimate signed-volume pressure using taker-buy volume where available; otherwise a close-location volume proxy is explicitly labelled.
- **Absorption:** candle/volume rejection proxy only. It is not order-book queue absorption.
- **Candidate:** daily bias, auction location and aligned 1H pressure/absorption must agree.

The profile is not true trade-at-price volume. Hourly taker-buy volume is not tick-level footprint or full order-flow data. The engine must expose these caveats in its output and UI.

## Frozen evidence baseline

Do not tune rules against the final holdout or re-run the completed comparison to chase better numbers. The comparison workflow and artifact remain the source for the baseline. New changes are evaluated prospectively or against new, separately reserved data.

## Build sequence

1. **Standalone engine:** isolate the tested auction logic and typed V30 result contract. (Started.)
2. **Market-data adapter:** fetch public Binance 1H klines with pagination, continuity checks and strict closed-candle handling; aggregate aligned 4H and 1D bars from the same hourly series.
3. **Paper lifecycle:** one open position per symbol, signal at 4H close, entry at next 4H open, realistic costs, stop-first OHLC ambiguity and 30-bar time expiry. Persist only in a dedicated V30 namespace.
4. **V30 workspace:** show auction state, POC/VAH/VAL/LVNs, pressure source and direction, absorption proxy, candidate risk plan, market-data health and matured paper outcomes.
5. **Prospective monitoring:** retain immutable rule/version identifiers and report performance by symbol and regime. Do not promote based on pooled results alone.

## Implementation status

The isolated evaluator is a first engineering slice, not a live scanner. Data acquisition, persistence, paper lifecycle, UI, schedule and deployment are not yet implemented. No production behaviour changes in this branch.
