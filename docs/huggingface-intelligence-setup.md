# Hugging Face Chronos intelligence setup

The Chronos smoke test is independent of Supabase and has already verified public CPU inference. The scheduled assessment worker writes only to `public.hf_intelligence_history`; it does not write to V29 signal, trade, alert, stop, or strategy state.

## One-time GitHub Actions secrets

In the GitHub repository, open **Settings → Secrets and variables → Actions → New repository secret** and add:

- `SUPABASE_URL`: copy the existing value from the Vercel project's environment variables.
- `SUPABASE_SERVICE_ROLE_KEY`: copy the existing server-side service-role value from Vercel. Never expose this in browser code, commit it, or paste it into chat.

No Hugging Face token is required for this public model.

## First run

After both secrets are saved, open **Actions → Hugging Face Chronos Intelligence → Run workflow** and run it against `feat/huggingface-intelligence-ui`.

The worker reads the existing `cxswitch:market` and `cxswitch:active_signals` KV snapshots, obtains completed 4-hour public OHLC candles, produces Chronos-3 Mini forecasts, computes a separate context assessment, and appends results to `hf_intelligence_history`.

Symbols for which Kraken does not return enough completed candles are skipped and reported; they are not silently assigned forecasts. The dashboard shows the last stored assessment and marks it stale after five hours.

## Feedback / learning

The worker evaluates forecasts once their 24-hour horizon has matured and records the realised close, percentage error, and directional hit. This is performance measurement, not online training: Chronos-3 Mini's pretrained weights remain unchanged. Any future calibration or fine-tuning must be a separate, evidence-led change.

## Scheduling

The workflow is configured for every four hours. GitHub scheduled workflows run from the repository's default branch, so the schedule becomes active after the workflow is merged to `main`. Manual dispatch can be used on the feature branch after the secrets are configured.
