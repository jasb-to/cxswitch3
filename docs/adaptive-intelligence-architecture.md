# CX Switch Adaptive Intelligence — Foundation

## Non-negotiable boundaries

- V29 remains the authoritative, unchanged benchmark. This subsystem must not import or call `lib/strategy.ts`, the V29 cron, V29 state mutators, reset handlers, trade-history writers, or exchange-order functions.
- The adaptive subsystem has its own types, strategy catalogue, assessments, storage namespace and alert lifecycle.
- Strategies are evaluated independently. One candidate never suppresses another candidate merely because it has ranked lower or another strategy has qualified.
- No exchange execution. Initial outputs are research/paper alerts.
- Chronos-3 is optional context behind a future forecast-provider interface. The first adaptive milestone must run without loading or calling Chronos.
- No strategy is considered validated merely because it is listed or its rules are implemented.

## Processing model

1. **Market data:** consume timestamped, closed OHLCV candles and derived features from the existing read-only market-data path. Keep source and candle timestamps.
2. **Market regime:** classify trend, range, transition, breakout and volatility conditions. The current deterministic classifier is a baseline; later versions can be trained against chronological, out-of-sample labels.
3. **Strategy registry:** maintain stable IDs, explicit rules, required data, invalidation and implementation/validation status.
4. **Independent evaluators:** each strategy returns zero or more candidates. No global winner-takes-all gate.
5. **Adaptive assessment:** join candidate + current regime + strategy/regime historical outcomes. Use sample size, average R and profit factor; do not treat indicator count as independent evidence.
6. **Alert lifecycle:** log every candidate, including rejected/forming candidates, and paper-track confirmed candidates. Only strategies with sufficient positive out-of-sample evidence may later become advisory-eligible.
7. **Feedback:** score outcomes after the full target/stop horizon, including fees and slippage. Train only on matured outcomes; use walk-forward evaluation and a final untouched holdout.

## First milestone delivered

- Typed contracts for market features, regimes, strategy definitions, candidates and performance.
- Catalogue of all 22 techniques supplied by the user. Every technique is marked `RESEARCH_ONLY` until a deterministic evaluator and validation evidence exist.
- Deterministic baseline regime classifier.
- Independent candidate assessor that returns every candidate, uses regime-specific performance with a strategy-wide fallback, and defaults unvalidated strategies to paper-only.
- Minimum initial validation threshold: 30 completed outcomes, positive average R and profit factor above 1. This is a safety floor, not proof of statistical significance. Higher sample sizes are required before assigning medium/high confidence.

## Adaptation policy

- Learn strategy performance separately by market regime, symbol and timeframe when data volume permits.
- Prefer regime-specific evidence; fall back to strategy-wide evidence only when regime-specific samples are insufficient.
- Confidence is a reliability label, not a calibrated probability.
- Never train on unfinished candles or outcomes that have not matured.
- Guard against look-ahead, survivorship, repeated overlapping samples, correlated setups, multiple testing and overfitting.
- If evidence deteriorates, downgrade confidence; do not silently rewrite strategy rules.

## Chronos decision

Chronos is not a dependency of this subsystem. Store forecasts as optional, timestamped context from a provider interface. Run ablation tests with and without forecasts. Keep Chronos only if it improves out-of-sample alert quality after costs; otherwise remove it without affecting the strategy engine.

## Next engineering stages

1. Build candle/feature adapters from the existing read-only Kraken snapshot.
2. Implement and unit-test the first deterministic evaluators: market structure, support/resistance, momentum/oscillators, FVG and confirmed breakout/retest.
3. Add isolated Supabase tables for adaptive candidates, matured outcomes, regime assessments and model versions.
4. Build walk-forward replay and paper-alert reporting before dashboard integration.
5. Train and compare a lightweight CPU model (e.g. LightGBM) against the deterministic regime baseline only after sufficient labelled data exists.
