create table if not exists public.trade_history (
  id text primary key,
  pair text not null,
  direction text not null,
  type text not null,
  entry numeric,
  stop numeric,
  initial_stop numeric,
  tp1 numeric,
  tp2 numeric,
  status text not null,
  reason text,
  signal_timestamp bigint not null,
  exit_price numeric,
  pnl numeric,
  regime text,
  record jsonb not null,
  created_at timestamptz not null default now()
);

alter table public.trade_history add column if not exists initial_stop numeric;
comment on column public.trade_history.pnl is 'Directional underlying-price move in percent; not leveraged account P&L.';

alter table public.trade_history enable row level security;
revoke all on table public.trade_history from public, anon, authenticated;
grant select, insert, update, delete on public.trade_history to service_role;

create index if not exists trade_history_pair_timestamp_idx
  on public.trade_history (pair, signal_timestamp desc);
create index if not exists trade_history_pair_direction_regime_idx
  on public.trade_history (pair, direction, regime);
create index if not exists trade_history_status_timestamp_idx
  on public.trade_history (status, signal_timestamp desc);
create index if not exists trade_history_regime_timestamp_idx
  on public.trade_history (regime, signal_timestamp desc);

-- Backfill terminal records from the previous permanent history table.
-- The id primary key makes this safe to rerun.
insert into public.trade_history
  (id, pair, direction, type, entry, stop, initial_stop, tp1, tp2, status, reason,
   signal_timestamp, exit_price, pnl, regime, record)
select
  id, pair, record->>'direction', record->>'type',
  nullif(record->>'entry','')::numeric,
  nullif(record->>'stop','')::numeric,
  coalesce(nullif(record->>'initialStop','')::numeric, nullif(record->>'stop','')::numeric),
  nullif(record->>'tp1','')::numeric,
  nullif(record->>'tp2','')::numeric,
  status, coalesce(record->>'exitReason', record->>'reason'),
  signal_timestamp,
  nullif(record->>'exitPrice','')::numeric,
  case
    when nullif(record->>'exitPrice','') is null or nullif(record->>'entry','') is null or (record->>'entry')::numeric = 0 then null
    when record->>'direction' = 'LONG' then (((record->>'exitPrice')::numeric / (record->>'entry')::numeric) - 1) * 100
    when record->>'direction' = 'SHORT' then (1 - ((record->>'exitPrice')::numeric / (record->>'entry')::numeric)) * 100
    else null
  end,
  coalesce(regime, record#>>'{context,regime}'),
  record
from public.signal_history_log
where status in ('TP_HIT','SL_HIT','EXPIRED','FAILED')
on conflict (id) do nothing;

-- Seed recent UI history once without overwriting an existing KV value.
insert into public.cxswitch_kv (key, value, updated_at)
select
  'cxswitch:signal_history',
  coalesce(jsonb_agg(record order by signal_timestamp asc), '[]'::jsonb),
  now()
from (
  select record, signal_timestamp
  from public.signal_history_log
  order by signal_timestamp desc
  limit 50
) recent
having count(*) > 0
on conflict (key) do nothing;
