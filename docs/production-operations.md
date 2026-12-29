# CXSwitch production operations

## Release source of truth

- GitHub default branch: `main`.
- Vercel project: `v0-crypto-trading-signal-dashboard`.
- Production domain: `https://cxswitch3.vercel.app`.
- The production release was synchronized from `feat/market-context-observability-v2` into `main`; do not treat the old feature branch as the long-term production source.
- `vercel.json` enables Git deployments from `main`. Preview branches are not production unless explicitly promoted.

## Cron

- Endpoint: `GET /api/cron`.
- Authentication: `CRON_SECRET` (never log or expose its value).
- Expected cadence: approximately every 10 minutes.
- The external scheduler is not configured in this repository or in the inspected Supabase `cron.job` list. Its provider/owner must be verified in the external scheduler's own console before changing or replacing it.
- Do not add a second Vercel Cron or Supabase pg_cron schedule until the existing trigger is identified. The distributed lock prevents concurrent runs, but it does not prevent two separate schedulers from creating extra runs at different offsets.
- Runtime safeguards: distributed lock `cxswitch:cron_lock`; minimum interval guard; heartbeat key `cxswitch:last_cron`.
- Health check: confirm `cxswitch:last_cron` advances every 10–12 minutes and that each successful scan records all 11 market observations. Treat a heartbeat older than 20 minutes as stale and investigate the external scheduler before manually invoking cron.

## Signal and Telegram policy

- V29 ENTRY_1 is the only actionable entry alert sent to Telegram.
- ENTRY_2 and ADD are setup observations only. They are stored with status `OBSERVATION`; they do not create positions or Telegram messages.
- Progressive market intelligence is advisory and does not gate V29.
- Never use a live trade alert to test Telegram delivery. Use the protected test endpoint only with an explicitly approved test.

## Dashboard history

- Recent live signal/activity history is stored in the bounded KV cache `cxswitch:signal_history`.
- Closed signal lifecycle records are archived in Supabase `public.trade_history`.
- The dashboard merges both sources by record ID, sorts by signal time, shows the latest 25 trade/signal lifecycle records, and includes retained ENTRY_2 / ADD observations.
- A manual symbol reset clears active/latest display pointers; it must not delete or hide archived history.

## Strategy and replay

- Production V29 entry rules and fixed 2x ATR stop / 5x ATR single target are authoritative.
- `scripts/minimal-ema-stoch-replay.mjs` replays the production V29 rules on the most recent 720 closed Kraken 4H candles for supported pairs.
- The replay is a historical research check, not a full portfolio backtest: it does not model alert latency, spread, partial fills, portfolio sizing or exchange execution. Record the sample period and long/short coverage when interpreting results.
- Do not change entry, exit, stop, target, sizing or trade-management rules without explicit approval and a separate strategy review.
