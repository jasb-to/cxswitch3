alter table public.trade_history
  add column if not exists signal_source text;

create index if not exists trade_history_signal_source_timestamp_idx
  on public.trade_history (signal_source, signal_timestamp desc);

comment on column public.trade_history.signal_source is
  'Origin of the record; e.g. choch_bearish for read-only research observations.';
