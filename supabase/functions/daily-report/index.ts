// daily-report: informe del día.
// - Cron (x-cron-secret, {"mode":"cron"}): genera el informe del DÍA ANTERIOR para cada usuario (en su zona horaria).
// - Usuario (JWT): genera/actualiza el informe de HOY hasta el momento.
import type { SupabaseClient } from "npm:@supabase/supabase-js@2";
import { adminClient, dayKeyTz, dayStartUtc, handle, HttpError, isCronCall, json, requireUser } from "../_shared/http.ts";
import { groqChat } from "../_shared/groq.ts";
import { summarizeTrades, type TradeRow } from "../_shared/stats.ts";
import { createProposal } from "../_shared/proposals.ts";

const usd = (x: number) => `${x < 0 ? "-" : ""}US$${Math.abs(x).toFixed(2)}`;

async function buildReport(db: SupabaseClient, userId: string, which: "today" | "yesterday") {
  const { data: s } = await db.from("settings").select("*").eq("user_id", userId).single();
  const { data: pf } = await db.from("portfolios").select("*").eq("user_id", userId).single();
  if (!s || !pf) return null;
  const tz = s.timezone || "America/Argentina/Buenos_Aires";
  const todayKey = dayKeyTz(tz);
  const key = which === "today" ? todayKey : dayKeyTz(tz, new Date(dayStartUtc(todayKey, tz).getTime() - 3600_000));
  const from = dayStartUtc(key, tz);
  const to = new Date(from.getTime() + 24 * 3600_000);
  const epoch = Number(pf.epoch);

  const { data: tr } = await db.from("trades").select("*").eq("user_id", userId).eq("epoch", epoch).gte("closed_at", from.toISOString()).lt("closed_at", to.toISOString());
  const trades = (tr ?? []) as TradeRow[];
  const st = summarizeTrades(trades);
  const { data: snaps } = await db.from("equity_snapshots").select("equity,ts").eq("user_id", userId).eq("epoch", epoch).gte("ts", from.toISOString()).lt("ts", to.toISOString()).order("ts");
  const eqStart = snaps?.length ? Number(snaps[0].equity) : null;
  const eqEnd = snaps?.length ? Number(snaps[snaps.length - 1].equity) : null;
  const { count: approvals } = await db.from("agent_events").select("id", { count: "exact", head: true }).eq("user_id", userId).eq("agent", "NEXUS").eq("verdict", "approve").gte("created_at", from.toISOString()).lt("created_at", to.toISOString());
  const { count: rejects } = await db.from("agent_events").select("id", { count: "exact", head: true }).eq("user_id", userId).eq("agent", "RISK").eq("verdict", "reject").gte("created_at", from.toISOString()).lt("created_at", to.toISOString());
  const stats = { ...st, date: key, timezone: tz, equity_start: eqStart, equity_end: eqEnd, entries_approved: approvals ?? 0, risk_rejections: rejects ?? 0, epoch };

  // Propuestas deterministas (requieren aprobación del usuario)
  const { data: week } = await db.from("trades").select("pnl_usd,exit_reason").eq("user_id", userId).eq("epoch", epoch).gte("closed_at", new Date(Date.now() - 7 * 86400_000).toISOString());
  const w = week ?? [];
  const notes: string[] = [];
  if (w.length >= 10) {
    const wr = w.filter((t) => Number(t.pnl_usd) > 0).length / w.length;
    if (wr < 0.35 && Number(s.approve_threshold) < 90) {
      if (await createProposal(db, userId, "approve_threshold", Number(s.approve_threshold) + 5, `Win rate de 7 días ${(wr * 100).toFixed(0)}% en ${w.length} operaciones: subir el umbral para ser más selectivo.`, s.approve_threshold, "daily-report")) notes.push("subir approve_threshold");
    }
    const ts = w.filter((t) => String(t.exit_reason).startsWith("time stop"));
    if (ts.length >= 4 && ts.reduce((a, t) => a + Number(t.pnl_usd), 0) < 0 && Number(s.time_stop_minutes) > 60) {
      if (await createProposal(db, userId, "time_stop_minutes", Math.max(60, Math.round(Number(s.time_stop_minutes) * 0.75)), `${ts.length} salidas por time stop con resultado negativo: acortar el tiempo máximo.`, s.time_stop_minutes, "daily-report")) notes.push("acortar time_stop_minutes");
    }
  }

  const fallback = `Informe ${key}: ${st.trades} operaciones cerradas (${st.wins} ganadas, ${st.losses} perdidas, win rate ${st.win_rate.toFixed(0)}%). ` +
    `PnL realizado ${usd(st.pnl_usd)}, fees ${usd(st.fees_usd)}, slippage ${usd(st.slippage_usd)}. ` +
    (eqStart !== null && eqEnd !== null ? `Equity ${usd(eqStart)} → ${usd(eqEnd)}. ` : "Sin snapshots de equity ese día. ") +
    `NEXUS aprobó ${approvals ?? 0} entradas; RISK bloqueó ${rejects ?? 0} candidatos. ` +
    (st.best ? `Mejor: ${st.best.symbol} ${usd(st.best.pnl_usd)}. ` : "") + (st.worst && st.trades > 1 ? `Peor: ${st.worst.symbol} ${usd(st.worst.pnl_usd)}. ` : "") +
    (notes.length ? `Propuestas pendientes de tu aprobación: ${notes.join(", ")}.` : "");
  let summary = fallback, ai = false;
  if (st.trades > 0 || (approvals ?? 0) > 0) { // no gastar IA en días vacíos
    const t = await groqChat(db, [
      { role: "system", content: "Sos NEXUS, coordinador de un sistema de trading SIMULADO de tokens Solana. Escribí un informe diario en español rioplatense (máx. 8 oraciones): qué pasó, qué funcionó, qué errores hubo y qué mirar mañana. Usá SOLO estos datos, sin inventar." },
      { role: "user", content: JSON.stringify({ stats, operaciones: trades.slice(0, 15).map((t) => ({ token: t.symbol, pnl: Number(t.pnl_usd).toFixed(3), salida: t.exit_reason })), propuestas: notes }) },
    ], 600);
    if (t) { summary = t; ai = true; }
  }
  await db.from("daily_reports").upsert({ user_id: userId, report_date: key, epoch, stats, summary, ai_generated: ai, created_at: new Date().toISOString() }, { onConflict: "user_id,report_date" });
  return { date: key, summary, stats, ai_generated: ai };
}

Deno.serve(handle(async (req) => {
  const db = adminClient();
  if (isCronCall(req)) {
    const { data: users } = await db.from("portfolios").select("user_id");
    let n = 0;
    for (const u of users ?? []) {
      try { if (await buildReport(db, String(u.user_id), "yesterday")) n++; } catch (e) { console.error(u.user_id, e); }
    }
    return json({ ok: true, reports: n });
  }
  if (req.method !== "POST") throw new HttpError(405, "Usá POST");
  const user = await requireUser(req, db);
  const r = await buildReport(db, user.id, "today");
  return json(r);
}));
