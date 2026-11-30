create table if not exists public.signal_history_log (
  id text primary key,
  pair text not null,
  signal_timestamp bigint not null,
  status text not null,
  regime text,
  record jsonb not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.signal_history_log enable row level security;
revoke all on table public.signal_history_log from public, anon, authenticated;
grant select, insert, update, delete on table public.signal_history_log to service_role;

create index if not exists signal_history_log_pair_timestamp_idx
  on public.signal_history_log (pair, signal_timestamp desc);
create index if not exists signal_history_log_status_timestamp_idx
  on public.signal_history_log (status, signal_timestamp desc);
create index if not exists signal_history_log_regime_timestamp_idx
  on public.signal_history_log (regime, signal_timestamp desc);

insert into public.signal_history_log (id, pair, signal_timestamp, status, regime, record)
select
  item->>'id',
  item->>'pair',
  coalesce(nullif(item->>'timestamp','')::bigint, 0),
  coalesce(item->>'status','ACTIVE'),
  coalesce(item->>'regime', item#>>'{context,regime}'),
  item
from public.cxswitch_kv kv
cross join lateral jsonb_array_elements(
  case when jsonb_typeof(kv.value)='array' then kv.value else '[]'::jsonb end
) as item
where kv.key='cxswitch:signal_history'
  and item ? 'id'
on conflict (id) do nothing;
