// nexus-chat: el usuario le pregunta a NEXUS. Responde SOLO con sus datos reales de la DB.
// Con Groq (si hay key y presupuesto) redacta la respuesta; si no, responde con plantillas de código.
import { adminClient, dayKeyTz, dayStartUtc, handle, HttpError, json, requireUser } from "../_shared/http.ts";
import { groqChat } from "../_shared/groq.ts";
import { loadUserContext, summarizeTrades, type TradeRow } from "../_shared/stats.ts";
import { createProposal, extractProposal, PROPOSABLE } from "../_shared/proposals.ts";

const usd = (x: number) => `${x < 0 ? "-" : ""}US$${Math.abs(x).toFixed(2)}`;

Deno.serve(handle(async (req) => {
  if (req.method !== "POST") throw new HttpError(405, "Usá POST");
  const db = adminClient();
  const user = await requireUser(req, db);
  const body = await req.json().catch(() => ({}));
  const message = String(body?.message ?? "").trim().slice(0, 1000);
  if (!message) throw new HttpError(400, "Mensaje vacío");

  await db.from("chat_messages").insert({ user_id: user.id, role: "user", content: message });
  const ctx = await loadUserContext(db, user.id);
  const tz = ctx.settings?.timezone ?? "America/Argentina/Buenos_Aires";
  const today = dayKeyTz(tz);
  const startToday = dayStartUtc(today, tz).getTime();
  const todays = ctx.trades.filter((t) => Date.parse(t.closed_at) >= startToday);
  const dayPnlEquity = ctx.equity - Number(ctx.portfolio.day_start_equity ?? ctx.equity);
  const facts = {
    fecha_hoy: today,
    estado_sistema: ctx.settings?.system_state,
    capital_inicial: Number(ctx.portfolio.initial_capital),
    cash: Number(ctx.portfolio.cash_usd),
    equity: ctx.equity,
    pnl_hoy_equity: dayPnlEquity,
    hoy: summarizeTrades(todays),
    historico: summarizeTrades(ctx.trades),
    posiciones_abiertas: ctx.positions.map((p: Record<string, unknown>) => ({ token: p.symbol, desde: p.opened_at, entrada: p.entry_price, ultimo: p.last_price, capital: p.capital_used, motivo: String(p.entry_reason ?? "").slice(0, 300) })),
    ultimas_operaciones: ctx.trades.slice(0, 8).map((t: TradeRow) => ({ token: t.symbol, cerrada: t.closed_at, pnl: Number(t.pnl_usd).toFixed(3), entrada: String(t.entry_reason ?? "").slice(0, 200), salida: t.exit_reason })),
    decisiones_recientes: ctx.events.filter((e: Record<string, unknown>) => ["NEXUS", "RISK", "EXIT"].includes(String(e.agent))).slice(0, 12)
      .map((e: Record<string, unknown>) => ({ agente: e.agent, token: e.symbol, veredicto: e.verdict, texto: String(e.explanation).slice(0, 180), cuando: e.created_at })),
    reglas: ctx.settings ? Object.fromEntries(Object.keys(PROPOSABLE).map((k) => [k, ctx.settings[k]])) : {},
  };

  const { data: hist } = await db.from("chat_messages").select("role,content").eq("user_id", user.id).order("created_at", { ascending: false }).limit(7);
  const history = (hist ?? []).reverse().slice(0, -1).map((m) => ({ role: m.role as "user" | "assistant", content: String(m.content).slice(0, 600) }));

  const system = "Sos NEXUS, coordinador de un sistema de trading SIMULADO (paper trading, dinero virtual) de tokens de Solana. " +
    "Respondé en español rioplatense, directo y breve. Usá EXCLUSIVAMENTE los DATOS en JSON; si algo no está, decí que no tenés ese dato. " +
    "Nunca inventes precios ni operaciones. No des consejo financiero sobre dinero real. Las reglas de riesgo las aplica el código y vos no las podés cambiar: " +
    "si creés que conviene cambiar una regla, agregá al final UNA línea exacta: PROPUESTA: {\"param\":\"<uno de " + Object.keys(PROPOSABLE).join(",") +
    ">\",\"value\":<número>,\"motivo\":\"<por qué>\"} — el usuario la aprueba o rechaza en Configuración.\n\nDATOS: " + JSON.stringify(facts);

  let answer = await groqChat(db, [{ role: "system", content: system }, ...history, { role: "user", content: message }], 700);
  let ai = Boolean(answer);
  let proposalNote = "";
  if (answer) {
    const { clean, proposal } = extractProposal(answer);
    answer = clean;
    if (proposal) {
      const ok = await createProposal(db, user.id, proposal.param, proposal.value, proposal.motivo, ctx.settings?.[proposal.param], "chat");
      if (ok) proposalNote = `\n\n📋 Dejé una propuesta: ${proposal.param} → ${proposal.value}. La podés aprobar o rechazar en Configuración.`;
    }
  } else {
    answer = fallbackAnswer(message, facts, ctx);
    ai = false;
  }
  const content = answer + proposalNote;
  await db.from("chat_messages").insert({ user_id: user.id, role: "assistant", content, ai_generated: ai });
  return json({ answer: content, ai_generated: ai });
}));

// deno-lint-ignore no-explicit-any
function fallbackAnswer(msg: string, f: any, ctx: any): string {
  const m = msg.toLowerCase();
  const pre = "(Respuesta automática sin IA) ";
  if (/compr|entr[oó]|por qu[eé] (abri|abr)/.test(m)) {
    const p = ctx.positions[0] ?? null;
    const last = ctx.trades[0] ?? null;
    if (p) return pre + `Última entrada abierta: ${p.symbol}. Motivo: ${String(p.entry_reason ?? "").slice(0, 600)}`;
    if (last) return pre + `La última compra fue ${last.symbol}. Motivo de entrada: ${String(last.entry_reason ?? "").slice(0, 600)}`;
    return pre + "Todavía no compré nada en este ciclo de capital.";
  }
  if (/cerr|vend|sali/.test(m)) {
    const t = ctx.trades[0];
    return t ? pre + `Última salida: ${t.symbol}, ${t.exit_reason}. Resultado ${usd(Number(t.pnl_usd))} (${Number(t.pnl_pct).toFixed(2)}%).` : pre + "Todavía no cerré ninguna operación.";
  }
  if (/hoy|pnl|gan|perd/.test(m)) {
    return pre + `Hoy (${f.fecha_hoy}): ${f.hoy.trades} operaciones cerradas, ${f.hoy.wins} ganadas / ${f.hoy.losses} perdidas, PnL realizado ${usd(f.hoy.pnl_usd)}. ` +
      `Variación de equity del día ${usd(f.pnl_hoy_equity)}. Equity actual ${usd(f.equity)}, cash ${usd(f.cash)}.`;
  }
  if (/error|equivoc|mal/.test(m)) {
    const losers = ctx.trades.filter((t: TradeRow) => Number(t.pnl_usd) < 0).slice(0, 3);
    if (!losers.length) return pre + "No tengo operaciones perdedoras registradas en este ciclo.";
    return pre + "Operaciones perdedoras recientes: " + losers.map((t: TradeRow) => `${t.symbol} (${usd(Number(t.pnl_usd))}, ${t.exit_reason})`).join("; ") +
      `. Fees totales pagadas: ${usd(f.historico.fees_usd)}, slippage ${usd(f.historico.slippage_usd)}.`;
  }
  if (/oportun|analiz|mirando/.test(m)) {
    const ev = f.decisiones_recientes.slice(0, 5);
    return ev.length ? pre + "Lo último que evalué: " + ev.map((e: Record<string, unknown>) => `${e.agente} ${e.token ?? ""}: ${e.texto}`).join(" | ") : pre + "No hay evaluaciones recientes (¿el sistema está iniciado?).";
  }
  if (/estrateg|mejor/.test(m)) {
    const by = Object.entries(f.historico.by_exit as Record<string, { n: number; pnl: number }>).map(([k, v]) => `${k}: ${v.n} ops, ${usd(v.pnl)}`).join("; ");
    return pre + (by ? `Resultados por tipo de salida: ${by}. Win rate ${f.historico.win_rate.toFixed(0)}% en ${f.historico.trades} operaciones.` : "Todavía no hay suficientes operaciones para comparar estrategias.");
  }
  return pre + `Estado: ${f.estado_sistema}. Equity ${usd(f.equity)}, ${f.posiciones_abiertas.length} posiciones abiertas, ${f.historico.trades} operaciones cerradas (win rate ${f.historico.win_rate.toFixed(0)}%). ` +
    "Podés preguntarme: por qué compraste, por qué cerraste, PnL de hoy, errores, oportunidades o mejor estrategia. Para respuestas más naturales configurá GROQ_API_KEY.";
}
