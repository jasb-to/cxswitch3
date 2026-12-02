# CXSwitch V29 — Minimal EMA + Stoch RSI Strategy

The production candidate is implemented in `lib/strategy.ts`. V29 uses the minimal daily EMA8/21 + closed 4H Stoch RSI entry model. Its current 4× ATR target is being revalidated in CI after the target adjustment; do not reuse the earlier 5× replay metrics as evidence for the 4× configuration. It deliberately removes the previous trendline and multi-stage V28 filters.

## Entry rules

1. Build UTC daily candles from six closed 4H candles. Incomplete UTC days are excluded.
2. Require at least 25 completed daily candles.
3. Direction is LONG when daily EMA 8 > EMA 21, SHORT when daily EMA 8 < EMA 21.
4. Use the latest closed 4H Stoch RSI K: LONG when K < 20; SHORT when K > 80.
5. A pair may have only one active position at a time.
6. Signal on the closed 4H candle; entry fill is the open of the next 4H candle, read from Kraken's currently forming 4H candle.

## Risk and exits

- ATR is 4H ATR(14), using the same true-range calculation as the research replay.
- Stop: 2 × 4H ATR from the actual next-4H-open fill.
- Single full target: 4 × 4H ATR from the actual fill.
- No partial TP1, no minimum R:R gate, no swing-stop widening, and no leverage/liquidation clamp.
- Positions remain active until the fixed stop or target is reached. Stop/target detection checks both the live ticker and the latest closed 4H candle high/low; if both levels were touched in one candle, the stop is recorded first, matching the replay. There is no time-based expiry, daily EMA reversal exit, 4H EMA5/13 exit, or opposite-Stoch exit.

## Explicitly removed from the entry/exit engine

- 4H trendline/pivot proximity.
- Stoch K/D cross requirement.
- Daily EMA5/13 fast bias.
- 4H EMA5/13 trade-management rules or live-momentum veto.
- Daily reversal and opposite-Stoch exits.
- Hysteresis, exhaustion lock, recent-exit cooldown, and 24-hour signal TTL.
- Regime-based sizing, correlation caps, swing stop adjustments, minimum R:R gate and TP1 partial handling.

Jarvis is advisory only. It can describe the daily direction and Stoch threshold but cannot veto a V29 signal.

## Research reference

The CI replay ran on 2026-12-02 against Kraken public spot OHLC: 10 pairs, 720 closed 4H candles per pair (latest candle 2026-12-02 08:00 UTC), completed UTC daily bars, next-4H-open fills, and a chronological last-30% out-of-sample split. The 4× target replay was rerun in CI on 2026-12-02 against Kraken public Spot OHLC: 10 pairs, 720 closed 4H candles per pair (2026-08-04 12:00 UTC to 2026-12-02 08:00 UTC), completed UTC daily bars, next-4H-open fills, and a chronological last-30% out-of-sample split. At 20 bps assumed round-trip costs, the 4× baseline produced 69 OOS trades, 46 wins and 23 losses (66.67% win rate), +3.6865% mean trade return per trade, PF 2.726, and 12.65% maximum drawdown in the sequential trade-return series. At 10 bps it produced +3.7865% expectancy and PF 2.801; at 40 bps, +3.4865% and PF 2.583. A same-data 5× baseline artifact produced 46 OOS trades, +4.7506% expectancy, PF 3.329 and 15.71% maximum drawdown at 20 bps. Thus 4× has a lower simulated drawdown and more trades, while 5× has higher per-trade expectancy and profit factor; 4× is a lower-target compromise, not the best setting on those metrics. Sample limitation: 68 of the 69 4× OOS trades were SHORT and only one was LONG, so long-side performance is not established.

**Important sample limitation:** 45 of the 46 OOS trades were SHORT and only one was LONG. The reported edge is therefore demonstrated primarily in the bearish sample; the long-side result is not statistically established. The replay is per-pair, not a portfolio simulation, and does not test portfolio-wide exposure or position sizing.

These are historical simulation results, not a promise or guarantee of future profitability. The replay does not model order-book depth, actual fill slippage, funding, user-specific fees, exchange outages, portfolio-level exposure, or manual execution behaviour. The system emits research/paper alerts only; it does not place or close exchange orders.

## Operational safeguards

- Kraken is the only market-data source.
- Signals use closed 4H candles and completed daily candles.
- The next 4H candle open must be available from Kraken before dispatch; otherwise the candidate is suppressed rather than sent with a guessed fill. If that candle has already touched the stop or target before the alert can be sent, the late signal is suppressed.
- A deterministic signal ID and Telegram claim prevent repeated dispatch of the same closed-candle signal.
- Existing reset, state persistence, history, Telegram and dashboard pipelines remain in place.
