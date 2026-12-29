create table if not exists public.market_intelligence_assessments (
  symbol text primary key,
  observed_at timestamptz not null,
  direction text not null check (direction in ('BULLISH','BEARISH','MIXED')),
  stage text not null check (stage in ('NEUTRAL','WATCH','DEVELOPING','CONFIRMED')),
  bullish_score numeric not null default 0,
  bearish_score numeric not null default 0,
  confidence_gap numeric not null default 0,
  bullish_evidence jsonb not null default '[]'::jsonb,
  bearish_evidence jsonb not null default '[]'::jsonb,
  assessment jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

create index if not exists market_intelligence_assessments_observed_at_idx
  on public.market_intelligence_assessments (observed_at desc);

alter table public.market_intelligence_assessments enable row level security;
revoke all on public.market_intelligence_assessments from anon, authenticated;
grant select, insert, update on public.market_intelligence_assessments to service_role;
