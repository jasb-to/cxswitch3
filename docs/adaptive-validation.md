# Adaptive execution realism and chronological validation

## Execution model
The original paper lifecycle records the signal candle close as an illustrative entry. It is not an executable fill and excludes transaction costs. It remains legacy research history and must not be combined with execution-aware validation results.

The isolated validator applies explicit defaults:
- Entry at the next candle open, never at the signal candle close.
- Adverse slippage on entry and exit (5 basis points per side by default).
- Notional fees on both sides (6 basis points per side by default).
- If the next open has already crossed stop or target, skip the setup rather than grant a retrospective fill.
- Gaps through stop/target exit at the opening price, then adverse slippage is applied.
- If both levels are touched inside one OHLC candle, assume stop first.
- Expire after 30 candles; each evaluation window is a hard boundary.
- Net R deducts both fees after execution slippage.

These are transparent assumptions, not a claim about actual exchange fees or market impact. Stress-test them before deployment.

## Chronological protocol
For at least 200 closed candles:
- First 60%: development reference.
- Next 20%: four sequential forward folds, each evaluated using only history available at each signal candle.
- Final 20%: untouched holdout.
- Signals are evaluated at candle close; executable entry begins at the following candle open.
- Every trade must enter and exit within its own fold/holdout partition.
- No random shuffling and no cross-fold trade carryover.

A strategy receives PASS only with at least 30 forward-fold trades, five in every fold, ten untouched holdout trades, positive average net R and profit factor above 1 in every forward fold and holdout. Otherwise it is FAIL or INSUFFICIENT_DATA.

The report is research output only. It does not write WALK_FORWARD_VALIDATED, unlock advisory status, send alerts, call the live scanner, or change V29. A separate reviewed promotion step is required after checking data coverage, cost sensitivity, and strategy-family correlation.

## Scope
This module is not wired into the scheduled scan or existing paper lifecycle yet. It is a deterministic offline validator to test and review before adding any production data path.
