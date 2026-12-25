create table if not exists public.hf_intelligence_history (
  id uuid primary key default gen_random_uuid(),
  run_id text not null,
  symbol text not null,
  timeframe text not null default '4h',
  observed_at timestamptz not null,
  source_snapshot_at timestamptz,
  signal_direction text,
  signal_status text,
  forecast_horizon integer not null default 6,
  forecast_quantiles jsonb not null,
  assessment jsonb not null,
  model_id text not null default 'amazon/chronos-3-mini',
  model_version text,
  evaluated_at timestamptz,
  actual_close numeric,
  forecast_median numeric,
  forecast_error_pct numeric,
  direction_hit boolean,
  evaluation jsonb,
  created_at timestamptz not null default now(),
  unique (run_id, symbol, timeframe)
);

alter table public.hf_intelligence_history enable row level security;
revoke all on table public.hf_intelligence_history from anon, authenticated;
grant all on table public.hf_intelligence_history to service_role;

create index if not exists hf_intelligence_history_symbol_observed_idx
  on public.hf_intelligence_history (symbol, observed_at desc);

create index if not exists hf_intelligence_history_pending_eval_idx
  on public.hf_intelligence_history (observed_at)
  where evaluated_at is null;
