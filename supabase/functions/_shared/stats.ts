// Estadísticas a partir de datos reales de la DB (compartido por chat e informes).
import type { SupabaseClient } from "npm:@supabase/supabase-js@2";

export interface TradeRow {
  symbol: string; token_address: string; opened_at: string; closed_at: string; capital_used: number; pnl_usd: number; pnl_pct: number;
  fees_usd: number; slippage_usd: number; entry_reason: string; exit_reason: string; explanation: string | null; agents: Record<string, unknown>;
}

export function summarizeTrades(trades: TradeRow[]) {
  const n = trades.length;
  const wins = trades.filter((t) => Number(t.pnl_usd) > 0);
  const losses = trades.filter((t) => Number(t.pnl_usd) <= 0);
  const pnl = trades.reduce((a, t) => a + Number(t.pnl_usd), 0);
  const fees = trades.reduce((a, t) => a + Number(t.fees_usd), 0);
  const slip = trades.reduce((a, t) => a + Number(t.slippage_usd), 0);
  const byExit: Record<string, { n: number; pnl: number }> = {};
  for (const t of trades) {
    const k = String(t.exit_reason || "").split(":")[0] || "otro";
    byExit[k] ??= { n: 0, pnl: 0 };
    byExit[k].n++; byExit[k].pnl += Number(t.pnl_usd);
  }
  const best = [...trades].sort((a, b) => Number(b.pnl_usd) - Number(a.pnl_usd))[0];
  const worst = [...trades].sort((a, b) => Number(a.pnl_usd) - Number(b.pnl_usd))[0];
  return {
    trades: n, wins: wins.length, losses: losses.length, win_rate: n ? (wins.length / n) * 100 : 0,
    pnl_usd: pnl, fees_usd: fees, slippage_usd: slip,
    avg_win: wins.length ? wins.reduce((a, t) => a + Number(t.pnl_usd), 0) / wins.length : 0,
    avg_loss: losses.length ? losses.reduce((a, t) => a + Number(t.pnl_usd), 0) / losses.length : 0,
    by_exit: byExit,
    best: best ? { symbol: best.symbol, pnl_usd: Number(best.pnl_usd) } : null,
    worst: worst ? { symbol: worst.symbol, pnl_usd: Number(worst.pnl_usd) } : null,
  };
}

export async function loadUserContext(db: SupabaseClient, userId: string) {
  const [settings, portfolio, positions, trades, events, proposals] = await Promise.all([
    db.from("settings").select("*").eq("user_id", userId).single(),
    db.from("portfolios").select("*").eq("user_id", userId).single(),
    db.from("positions").select("symbol,token_address,opened_at,entry_price,last_price,qty,capital_used,stop_price,take_profit_price,entry_reason").eq("user_id", userId),
    db.from("trades").select("symbol,token_address,opened_at,closed_at,capital_used,pnl_usd,pnl_pct,fees_usd,slippage_usd,entry_reason,exit_reason,explanation,agents,epoch").eq("user_id", userId).order("closed_at", { ascending: false }).limit(100),
    db.from("agent_events").select("agent,symbol,verdict,score,explanation,created_at").eq("user_id", userId).order("created_at", { ascending: false }).limit(60),
    db.from("rule_proposals").select("param,current_value,proposed_value,status,created_at").eq("user_id", userId).order("created_at", { ascending: false }).limit(10),
  ]);
  const pf = portfolio.data ?? {};
  const epoch = Number(pf.epoch ?? 1);
  const pos = positions.data ?? [];
  const posValue = pos.reduce((a: number, p: Record<string, unknown>) => a + Number(p.qty) * Number(p.last_price ?? p.entry_price), 0);
  const equity = Number(pf.cash_usd ?? 0) + posValue;
  return {
    settings: settings.data, portfolio: pf, positions: pos, equity, posValue,
    trades: ((trades.data ?? []) as Array<TradeRow & { epoch: number }>).filter((t) => Number(t.epoch) === epoch),
    events: events.data ?? [], proposals: proposals.data ?? [],
  };
}
