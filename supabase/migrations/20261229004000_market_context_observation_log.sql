create table if not exists public.market_context_observations (
  id bigint generated always as identity primary key,
  run_id text not null,
  symbol text not null,
  observed_at timestamptz not null,
  price numeric,
  market_regime text,
  signal_direction text,
  signal_type text,
  signal_entry numeric,
  signal_stop numeric,
  signal_target numeric,
  macro_context jsonb not null default '{}'::jsonb,
  asset_context jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  constraint market_context_observations_run_symbol_key unique (run_id, symbol)
);
create index if not exists market_context_observations_observed_at_idx
  on public.market_context_observations (observed_at desc);
create index if not exists market_context_observations_symbol_observed_at_idx
  on public.market_context_observations (symbol, observed_at desc);
alter table public.market_context_observations enable row level security;
revoke all on table public.market_context_observations from anon, authenticated;
grant select, insert on table public.market_context_observations to service_role;
grant usage, select on sequence public.market_context_observations_id_seq to service_role;
