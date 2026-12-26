# CX Switch Adaptive Intelligence — Foundation

## Non-negotiable boundaries

- V29 remains the authoritative, unchanged benchmark. This subsystem must not import or call `lib/strategy.ts`, the V29 cron, V29 state mutators, reset handlers, trade-history writers, or exchange-order functions.
- The adaptive subsystem has its own types, ten-strategy catalogue and assessment logic. Isolated persistence and a paper-alert lifecycle are still to be built; they must not reuse V29 or Chronos state.
- Strategies are evaluated independently. One candidate never suppresses another candidate merely because it has ranked lower or another strategy has qualified.
- No exchange execution. Initial outputs are research/paper alerts.
- Chronos-3 is optional context behind a future forecast-provider interface. The first adaptive milestone must run without loading or calling Chronos.
- No strategy is considered validated merely because it is listed or its rules are implemented.

## Selected first-wave strategies

The first wave is deliberately limited to ten strategies with relatively objective definitions, useful crypto-market coverage and feasible OHLCV-based testing:

1. Market Structure.
2. Break of Structure / Change of Character.
3. Support & Resistance.
4. Breakouts & Retests.
5. Fair Value Gaps.
6. Supply & Demand / Order Blocks.
7. Momentum (MACD, moving-average momentum, Supertrend).
8. Oscillators (RSI and Stochastic).
9. Divergence.
10. Volume Analysis (volume expansion, VWAP and volume distribution).

The following are deferred rather than permanently rejected: Fibonacci retracements, candlestick patterns, Heikin Ashi, Renko, Elliott Wave, harmonic patterns, reversal chart patterns, trend lines, dynamic moving-average levels, Gann angles and moon phases. They can be reconsidered only if they add distinct, measurable value beyond the first ten.

Some selected strategies are related. Market Structure and BoS/CoC describe connected parts of price structure; momentum and oscillators can be correlated; breakout, FVG and order-block conditions may overlap. The decision layer must track this dependence and must not inflate confidence by counting correlated features as independent votes.

## Processing model

1. **Market data:** consume timestamped, closed OHLCV candles and derived features from the existing read-only market-data path. Keep source and candle timestamps.
2. **Market regime:** classify trend, range, transition, breakout and volatility conditions. The current deterministic classifier is a baseline; later versions can be trained against chronological, out-of-sample labels.
3. **Strategy registry:** maintain stable IDs, explicit rules, required data, invalidation and implementation/validation status.
4. **Independent evaluators:** each strategy returns zero or more candidates. No global winner-takes-all gate.
5. **Adaptive assessment:** join candidate + current regime + strategy/regime historical outcomes. Use sample size, average R and profit factor; do not treat indicator count as independent evidence.
6. **Alert lifecycle:** log every candidate, including rejected/forming candidates, and paper-track confirmed candidates. Only strategies with sufficient positive out-of-sample evidence may later become advisory-eligible.
7. **Feedback:** score outcomes after the full target/stop horizon, including fees and slippage. Train only on matured outcomes; use walk-forward evaluation and a final untouched holdout.

## First implementation milestone delivered

- Typed contracts, the exact ten-strategy registry, deterministic regime classifier and independent candidate assessor.
- Initial deterministic OHLCV evaluators for all ten strategy families. They use confirmed pivots, closed-candle break conditions, ATR-based risk geometry and explicit evidence strings.
- Read-only Kraken public OHLCV adapter for 15M, 1H, 4H and 1D. It requests no ticker, private account or order endpoints, checks candle close boundaries again and isolates per-symbol fetch failures.
- Scan orchestrator that runs market data → regime → all independent evaluators → assessment. The isolated `cxswitch:adaptive:v1` KV namespace stores scan snapshots, idempotent paper candidates, lifecycle state and performance aggregates. An authenticated `POST /api/adaptive/scan` endpoint triggers the scan.
- Independent GitHub Actions schedule at minute 47 every four hours (`47 */4 * * *`) calls only the adaptive endpoint. It has its own concurrency group and does not invoke the V29 or Chronos workers. It runs only when the selected workflow ref is `main` and requires the GitHub Actions `CRON_SECRET` to match the Vercel environment secret. Scheduled activation therefore begins only after the PR is merged to the default branch.
- Paper lifecycle evaluates only closed candles after the candidate's entry candle. It resolves stop, target or 30-bar time expiry; when stop and target are both inside one OHLC candle, it conservatively records the stop first. Outcomes are stored separately and aggregated by strategy and regime, with an `ALL` fallback. The rolling outcome history is capped at the latest 5,000 matured candidates. These descriptive statistics feed the next scan but always retain `UNVALIDATED` status.
- A separate `/adaptive` graphical workspace shows scanner health, ten-strategy coverage, paper candidates, matured outcomes and regime performance. The main dashboard is retained; a small launcher links to the research workspace.
- With no matured performance rows, every candidate remains `PAPER_ONLY`. Advisory eligibility additionally requires an explicit `WALK_FORWARD_VALIDATED` performance record, chronological walk-forward evaluation and an untouched holdout; the 30-outcome threshold, positive average R and profit factor above 1 are only minimum floors, not proof of statistical significance.
- Regression tests execute the TypeScript evaluator against synthetic OHLCV and check malformed data, risk geometry and V29/Chronos/execution boundaries.

### Evaluator limitations (deliberate first-pass rules)

- Trend strength is currently an EMA-slope proxy, not ADX. RSI uses a simple rolling gain/loss calculation; Stochastic is a rolling %K range position.
- Volume analysis currently uses volume expansion and rolling 20-bar VWAP, not a full volume profile. Momentum uses MACD and EMA21, not Supertrend.
- FVG and order-block candidates require a later closed-candle retest, but zone ageing, partial mitigation and invalidation history are not yet persisted.
- These are research definitions to test and refine; none is marked validated or advisory-eligible by default.

## Adaptation policy

- Learn strategy performance separately by market regime, symbol and timeframe when data volume permits.
- Prefer regime-specific evidence; fall back to strategy-wide evidence only when regime-specific samples are insufficient.
- Confidence is a reliability label, not a calibrated probability.
- Never train on unfinished candles or outcomes that have not matured.
- Guard against look-ahead, survivorship, repeated overlapping samples, correlated setups, multiple testing and overfitting.
- If evidence deteriorates, downgrade confidence; do not silently rewrite strategy rules.

## Chronos decision

Chronos is not a dependency of this subsystem. Store forecasts as optional, timestamped context from a provider interface. Run ablation tests with and without forecasts. Keep Chronos only if it improves out-of-sample alert quality after costs; otherwise remove it without affecting the strategy engine.

## Remaining engineering stages

1. Add historical replay with realistic fees/slippage, chronological walk-forward splits and a final untouched holdout. The live paper tracker is not a substitute for backtesting.
2. Review KV index growth and concurrency behaviour before increasing scan frequency or symbol coverage; move to dedicated indexed tables only after schema and migration review.
3. Improve candidate invalidation and partial zone mitigation where the current strategy definitions need it; version evaluator rules so historical results remain interpretable.
4. Add per-symbol/timeframe attribution and correlated setup overlap controls. Current performance aggregates are strategy/regime and strategy-wide summaries.
5. Only after sufficient matured labels, compare a lightweight CPU model (e.g. LightGBM) with the deterministic baseline. No ML training is currently implemented.
6. Validate performance net of fees/slippage and test stability across multiple market regimes before enabling any advisory output.
