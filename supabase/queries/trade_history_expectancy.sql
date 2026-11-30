-- Analytics source of truth: closed trades only, never the hot KV cache.
-- pnl is the directional underlying-price move in percent (not leveraged/account P&L).
-- R multiple is derived from the original entry-to-stop risk; fees, funding and slippage are excluded.
select
  pair,
  direction,
  regime,
  count(*) as trades,
  count(*) filter (where pnl > 0) as wins,
  count(*) filter (where pnl <= 0) as losses,
  round(100.0 * count(*) filter (where pnl > 0) / nullif(count(*) filter (where pnl is not null), 0), 2) as win_rate_pct,
  round(avg(pnl)::numeric, 3) as avg_directional_move_pct,
  round(avg(
    pnl / nullif(abs(entry - initial_stop) / nullif(entry, 0) * 100, 0)
  )::numeric, 3) as expectancy_r
from public.trade_history
where status in ('TP_HIT', 'SL_HIT', 'EXPIRED', 'FAILED')
  and pnl is not null
group by pair, direction, regime
order by trades desc, pair, direction, regime;
