// NEXUS: coordinador. Combina agentes con pesos fijos, aplica RISK (reglas duras en código) y ejecuta
// la simulación. La IA (si existe) SOLO redacta explicaciones: nunca decide ni pisa una regla de riesgo.
import { exitAgent, fmt, security, sniper, scout, whale } from "./agents.ts";
import { discoverTokenAddresses, fetchBestPairs, fetchPairsByAddress } from "./dexscreener.ts";
import { fetchSecurityReport } from "./rugcheck.ts";
import { simulateBuy, simulateSell, sizePosition } from "./sim.ts";
import type {
  AgentEvent, AgentResult, Candidate, EngineStore, Explainer, IntegrationHealth, MarketPair, Position, SecurityReport,
  Settings, TradeRecord, UserContext,
} from "./types.ts";

export const WEIGHTS = { SCOUT: 0.15, SECURITY: 0.3, WHALE: 0.15, SNIPER: 0.4 } as const;

export function dayKey(tz: string, d = new Date()): string {
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
  } catch {
    return d.toISOString().slice(0, 10);
  }
}

export function combinedScore(c: Candidate): number {
  return Math.round(
    WEIGHTS.SCOUT * c.scout.score + WEIGHTS.SECURITY * (c.security?.score ?? 0) +
      WEIGHTS.WHALE * (c.whale?.score ?? 0) + WEIGHTS.SNIPER * (c.sniper?.score ?? 0),
  );
}

export interface RiskInput {
  settings: Settings;
  equity: number;
  cash: number;
  openPositions: Position[];
  recentlyClosed: string[];
  halted: boolean;
  candidate: Candidate;
}

export interface RiskOutput {
  approved: boolean;
  blocks: string[];
  notional: number;
  sizeDetails: Record<string, number>;
  combined: number;
}

/** RISK: reglas duras. Cualquier bloqueo => no se opera, sin importar el score ni la IA. */
export function riskCheck(i: RiskInput): RiskOutput {
  const s = i.settings, c = i.candidate, p = c.pair;
  const blocks: string[] = [];
  const combined = combinedScore(c);
  if (s.system_state !== "running") blocks.push(`sistema en estado "${s.system_state}": no se abren posiciones`);
  if (i.halted) blocks.push(`pérdida diaria ≥ ${s.max_daily_loss_pct}%: entradas frenadas hasta mañana`);
  if (i.openPositions.length >= s.max_open_positions) blocks.push(`ya hay ${i.openPositions.length}/${s.max_open_positions} posiciones abiertas`);
  if (i.openPositions.some((o) => o.token_address === p.token_address)) blocks.push("ya hay una posición en este token");
  if (i.recentlyClosed.includes(p.token_address)) blocks.push("token cerrado hace menos de 60 min (enfriamiento)");
  if (p.price_usd === null || p.liquidity_usd === null) blocks.push("sin datos de precio/liquidez");
  if (!c.scout.pass) blocks.push("SCOUT no aprobó");
  if (!c.security || c.security.noData) blocks.push("sin datos de seguridad (RugCheck)");
  else if (!c.security.pass) blocks.push("SECURITY no aprobó");
  if (!c.sniper || c.sniper.noData) blocks.push("sin datos de momentum (5m)");
  else if (!c.sniper.pass) blocks.push("SNIPER sin señal de entrada");
  if (c.whale?.noData) blocks.push("sin datos de flujo (WHALE)");
  if (combined < s.approve_threshold) blocks.push(`score combinado ${combined} < umbral ${s.approve_threshold}`);
  let notional = 0;
  let sizeDetails: Record<string, number> = {};
  if (p.price_usd !== null && p.liquidity_usd !== null) {
    const sz = sizePosition(i.equity, i.cash, p.price_usd, p.liquidity_usd, s);
    notional = sz.notional;
    sizeDetails = sz.details;
    if (!sz.ok) blocks.push(sz.reason);
  }
  return { approved: blocks.length === 0, blocks, notional, sizeDetails, combined };
}

export function entryExplanation(c: Candidate, r: RiskOutput, fillPrice: number): string {
  return `Compré ${c.pair.symbol} por ${fmt.usd(r.notional)} a ${fillPrice.toPrecision(4)} (score combinado ${r.combined}). ` +
    `SCOUT: ${c.scout.explanation} SECURITY: ${c.security?.explanation} SNIPER: ${c.sniper?.explanation} WHALE: ${c.whale?.explanation}`;
}

export function exitExplanation(pos: Position, reason: string, pnl: number, pnlPct: number): string {
  return `Cerré ${pos.symbol}: ${reason}. Resultado ${pnl >= 0 ? "+" : ""}${fmt.usd(pnl).replace("US$-", "-US$")} (${fmt.pct(pnlPct)}) neto de fees y slippage.`;
}

export interface TickOptions {
  maxScan?: number;
  maxSecurityChecks?: number;
  securityCacheMs?: number;
  now?: () => number;
  tickId?: string;
  log?: (msg: string) => void;
}

export interface MarketScan {
  pairs: MarketPair[];
  candidates: Candidate[]; // con security/whale/sniper calculados (los que llegaron a esa etapa)
  health: IntegrationHealth[];
}

/** Escaneo de mercado compartido por todos los usuarios en el tick (una sola ronda de requests). */
export async function scanMarket(store: EngineStore, scoutSettings: Settings, opts: TickOptions = {}): Promise<MarketScan> {
  const health: IntegrationHealth[] = [];
  const now = opts.now?.() ?? Date.now();
  const disc = await discoverTokenAddresses(opts.maxScan ?? 30);
  health.push(disc.health);
  if (!disc.addresses.length) return { pairs: [], candidates: [], health };
  const bp = await fetchBestPairs(disc.addresses, disc.boosted);
  health.push(bp.health);
  const pairs = [...bp.pairs.values()];
  const candidates: Candidate[] = pairs.map((p) => ({ pair: p, scout: scout(p, scoutSettings, now) }));
  // SNIPER y WHALE (parcial) son baratos: se calculan para todos los que pasan SCOUT.
  for (const c of candidates) if (c.scout.pass) c.sniper = sniper(c.pair);
  // RugCheck solo para los que pasan SCOUT + SNIPER (ahorra requests a la API pública).
  const toCheck = candidates.filter((c) => c.scout.pass && c.sniper?.pass)
    .sort((a, b) => (b.sniper!.score + b.scout.score) - (a.sniper!.score + a.scout.score))
    .slice(0, opts.maxSecurityChecks ?? 5);
  let rcHealth: IntegrationHealth | null = null;
  for (const c of toCheck) {
    let rep: SecurityReport | null = await store.getSecurityCache(c.pair.token_address, opts.securityCacheMs ?? 20 * 60000);
    if (!rep) {
      const res = await fetchSecurityReport(c.pair.token_address);
      rep = res.report;
      rcHealth = res.health;
      if (rep.ok) await store.setSecurityCache(rep);
    }
    c.securityReport = rep;
  }
  if (rcHealth) health.push(rcHealth);
  for (const c of candidates) if (c.scout.pass) c.whale = whale(c.pair, c.securityReport);
  return { pairs, candidates, health };
}

export interface TickSummary {
  tick_id: string;
  users: number;
  tokens_scanned: number;
  scout_passed: number;
  security_checked: number;
  opened: number;
  closed: number;
  events: number;
  health: IntegrationHealth[];
  notes: string[];
}

function uuid(): string {
  return crypto.randomUUID();
}

/** Un ciclo completo para todos los usuarios con el sistema corriendo (o con posiciones a gestionar). */
export async function runTick(store: EngineStore, explainer: Explainer | null, opts: TickOptions = {}): Promise<TickSummary> {
  const tickId = opts.tickId ?? uuid();
  const now = opts.now?.() ?? Date.now();
  const nowIso = new Date(now).toISOString();
  const log = opts.log ?? (() => {});
  const summary: TickSummary = { tick_id: tickId, users: 0, tokens_scanned: 0, scout_passed: 0, security_checked: 0, opened: 0, closed: 0, events: 0, health: [], notes: [] };

  const users = await store.getUsersToProcess();
  summary.users = users.length;
  if (!users.length) { summary.notes.push("no hay usuarios con el sistema activo"); return summary; }

  // 1) Precios actuales de posiciones abiertas (todas las cuentas, por dirección de par)
  const pairAddrs = [...new Set(users.flatMap((u) => u.openPositions.map((p) => p.pair_address)))];
  let live = new Map<string, MarketPair>();
  if (pairAddrs.length) {
    const r = await fetchPairsByAddress(pairAddrs);
    live = r.pairs;
    summary.health.push(r.health);
  }

  // 2) Escaneo de mercado compartido (solo si alguien puede abrir posiciones)
  const anyRunning = users.some((u) => u.settings.system_state === "running");
  let scan: MarketScan = { pairs: [], candidates: [], health: [] };
  if (anyRunning) {
    // Filtros de SCOUT globales = los más laxos entre usuarios activos; luego se re-evalúa por usuario.
    const running = users.filter((u) => u.settings.system_state === "running").map((u) => u.settings);
    const loose: Settings = {
      ...running[0],
      min_liquidity_usd: Math.min(...running.map((s) => s.min_liquidity_usd)),
      min_volume_h1_usd: Math.min(...running.map((s) => s.min_volume_h1_usd)),
      min_pair_age_minutes: Math.min(...running.map((s) => s.min_pair_age_minutes)),
      max_pair_age_hours: Math.max(...running.map((s) => s.max_pair_age_hours)),
    };
    scan = await scanMarket(store, loose, opts);
    summary.health.push(...scan.health);
    summary.tokens_scanned = scan.pairs.length;
    summary.scout_passed = scan.candidates.filter((c) => c.scout.pass).length;
    summary.security_checked = scan.candidates.filter((c) => c.securityReport).length;
  }

  // Salud agregada por integración (si una llamada falló, queda en falso)
  const byName = new Map<string, IntegrationHealth>();
  for (const h of summary.health) {
    const prev = byName.get(h.name);
    byName.set(h.name, prev ? { ...h, ok: prev.ok && h.ok, error: [prev.error, h.error].filter(Boolean).join(" | ") || null } : h);
  }
  for (const h of byName.values()) await store.setIntegration(h);

  // 3) Por usuario
  for (const u of users) {
    const events: AgentEvent[] = [];
    const ev = (e: Omit<AgentEvent, "user_id" | "tick_id">) => events.push({ ...e, user_id: u.settings.user_id, tick_id: tickId });
    try {
      const res = await processUser(store, explainer, u, scan, live, ev, now, nowIso, tickId);
      summary.opened += res.opened;
      summary.closed += res.closed;
    } catch (e) {
      ev({ agent: "NEXUS", verdict: "info", explanation: `Error interno procesando el ciclo: ${(e as Error).message}` });
      log(`user ${u.settings.user_id}: ${(e as Error).stack}`);
    }
    await store.insertEvents(events);
    summary.events += events.length;
  }
  return summary;
}

async function processUser(
  store: EngineStore, explainer: Explainer | null, u: UserContext, scan: MarketScan,
  live: Map<string, MarketPair>, ev: (e: Omit<AgentEvent, "user_id" | "tick_id">) => void, now: number, nowIso: string, tickId: string,
): Promise<{ opened: number; closed: number }> {
  const s = u.settings;
  const pf = u.portfolio;
  let cash = pf.cash_usd;
  let opened = 0, closed = 0;
  const open = [...u.openPositions];

  // EXIT: gestionar posiciones abiertas con precios reales
  const marks: Array<{ id: string; last_price: number | null; last_liquidity_usd: number | null; highest_price: number; last_price_at: string | null }> = [];
  for (const pos of [...open]) {
    const lp = live.get(pos.pair_address);
    const d = exitAgent(pos, lp, s, s.system_state, now);
    if (d.action === "close" && d.price !== null) {
      const fill = simulateSell(d.price, pos.qty, d.liquidity ?? pos.last_liquidity_usd ?? pos.entry_liquidity_usd, s);
      const pnl = fill.cash_delta - pos.capital_used;
      const pnlPct = (pnl / pos.capital_used) * 100;
      let explanation = exitExplanation(pos, d.reason, pnl, pnlPct);
      let ai = false;
      if (explainer) {
        const t = await explainer.explain("exit", { token: pos.symbol, motivo: d.reason, pnl_usd: pnl, pnl_pct: pnlPct, entrada: pos.entry_reason, minutos: (now - Date.parse(pos.opened_at)) / 60000 });
        if (t) { explanation = t; ai = true; }
      }
      const trade: TradeRecord = {
        user_id: s.user_id, epoch: pf.epoch, position_id: pos.id, token_address: pos.token_address, symbol: pos.symbol, name: pos.name,
        pair_address: pos.pair_address, opened_at: pos.opened_at, closed_at: nowIso, capital_used: pos.capital_used,
        entry_price: pos.entry_price, exit_price: d.price, effective_entry_price: pos.effective_entry_price, effective_exit_price: fill.effective_price,
        qty: pos.qty, proceeds_usd: fill.cash_delta, fees_usd: pos.entry_fees_usd + fill.dex_fee_usd + fill.network_fee_usd,
        slippage_usd: pos.entry_slippage_usd + fill.slippage_usd, pnl_usd: pnl, pnl_pct: pnlPct, entry_reason: pos.entry_reason,
        exit_reason: d.reason, agents: { ...pos.agents, EXIT: { reason: d.reason, mark_change_pct: d.pnl_pct_mark } }, explanation, ai_explained: ai,
      };
      await store.closePosition(pos.id, trade, fill.cash_delta);
      cash += fill.cash_delta;
      open.splice(open.indexOf(pos), 1);
      closed++;
      ev({ agent: "EXIT", token_address: pos.token_address, symbol: pos.symbol, score: Math.round(d.pnl_pct_mark ?? 0), verdict: "close", explanation: `${d.reason}. PnL neto ${fmt.usd(pnl)} (${fmt.pct(pnlPct)}).`, data: { pnl_usd: pnl, fill } });
    } else {
      if (d.price !== null) marks.push({ id: pos.id, last_price: d.price, last_liquidity_usd: d.liquidity, highest_price: d.highest, last_price_at: nowIso });
      pos.last_price = d.price ?? pos.last_price;
      pos.highest_price = d.highest;
      ev({ agent: "EXIT", token_address: pos.token_address, symbol: pos.symbol, score: d.pnl_pct_mark === null ? null : Math.round(d.pnl_pct_mark), verdict: d.action === "no_data" ? "no_data" : "hold", explanation: d.reason });
    }
  }
  if (marks.length) await store.updatePositionMarks(marks);

  // Equity a precio de mercado (si no hay precio actual, último conocido; si no, precio de entrada)
  const posValue = open.reduce((a, p) => a + p.qty * (live.get(p.pair_address)?.price_usd ?? p.last_price ?? p.entry_price), 0);
  const equity = cash + posValue;

  // Día y pérdida diaria
  const today = dayKey(s.timezone, new Date(now));
  let dayStart = pf.day_start_equity ?? equity;
  let haltedKey = pf.halted_day_key;
  const patch: Record<string, unknown> = {};
  if (pf.day_key !== today) { dayStart = equity; patch.day_key = today; patch.day_start_equity = equity; haltedKey = null; patch.halted_day_key = null; }
  const dayPnlPct = dayStart > 0 ? ((equity - dayStart) / dayStart) * 100 : 0;
  let halted = haltedKey === today;
  if (!halted && dayPnlPct <= -s.max_daily_loss_pct) {
    halted = true;
    patch.halted_day_key = today;
    ev({ agent: "RISK", verdict: "reject", score: Math.round(dayPnlPct * 10) / 10, explanation: `Pérdida diaria ${dayPnlPct.toFixed(2)}% alcanzó el límite de -${s.max_daily_loss_pct}%: se frenan nuevas entradas hasta mañana (${s.timezone}).` });
  }
  if (Object.keys(patch).length) await store.updatePortfolio(s.user_id, patch);

  // ENTRADAS
  if (s.system_state === "running") {
    const own = scan.candidates.map((c) => ({ ...c, scout: scout(c.pair, s, now) }));
    const passed = own.filter((c) => c.scout.pass);
    ev({ agent: "SCOUT", verdict: scan.pairs.length ? "info" : "no_data", score: passed.length, explanation: scan.pairs.length
      ? `Escaneé ${scan.pairs.length} tokens Solana recientes en DexScreener; ${passed.length} pasan filtros (liq ≥ ${fmt.usd(s.min_liquidity_usd)}, vol 1h ≥ ${fmt.usd(s.min_volume_h1_usd)}, edad ${s.min_pair_age_minutes} min–${s.max_pair_age_hours} h).`
      : "Sin datos: DexScreener no devolvió tokens en este ciclo. No se opera.", data: { scanned: scan.pairs.length, passed: passed.length } });
    // seguridad por usuario (umbral propio), sobre el reporte compartido
    for (const c of passed) if (c.securityReport) c.security = security(c.securityReport, s);
    const ranked = passed.filter((c) => c.sniper?.pass && c.security).sort((a, b) => combinedScore(b) - combinedScore(a));
    if (!ranked.length) {
      ev({ agent: "NEXUS", verdict: "hold", explanation: passed.length ? "Ningún candidato con señal de entrada y verificación de seguridad en este ciclo. Sigo mirando." : "Nada que analizar a fondo en este ciclo." });
    }
    let evaluated = 0;
    for (const c of ranked) {
      if (evaluated >= 2) break;
      evaluated++;
      const p = c.pair;
      for (const a of [c.security, c.whale, c.sniper] as (AgentResult | undefined)[]) {
        if (a) ev({ agent: a.agent, token_address: p.token_address, symbol: p.symbol, score: a.score, verdict: a.noData ? "no_data" : a.pass ? "pass" : "fail", explanation: a.explanation, data: a.agent === "SECURITY" ? { lp_locked_pct: c.securityReport?.lp_locked_pct, top10: c.securityReport?.top10_holders_pct } : a.data });
      }
      const r = riskCheck({ settings: s, equity, cash, openPositions: open, recentlyClosed: u.recentlyClosed, halted, candidate: c });
      ev({ agent: "RISK", token_address: p.token_address, symbol: p.symbol, score: r.approved ? 100 : 0, verdict: r.approved ? "approve" : "reject",
        explanation: r.approved ? `Aprobado: arriesgo ${fmt.usd(r.sizeDetails.risk_usd)} (${s.risk_per_trade_pct}% de ${fmt.usd(r.sizeDetails.base_usd)}), posición ${fmt.usd(r.notional)}, impacto ${r.sizeDetails.impact_pct?.toFixed(3)}%, costos ida+vuelta ${r.sizeDetails.round_trip_cost_pct?.toFixed(2)}%.` : `Bloqueado: ${r.blocks.join("; ")}.`,
        data: { blocks: r.blocks, size: r.sizeDetails } });
      if (!r.approved) {
        ev({ agent: "NEXUS", token_address: p.token_address, symbol: p.symbol, score: r.combined, verdict: "reject", explanation: `Rechazo ${p.symbol} (score ${r.combined}): ${r.blocks[0]}.` });
        continue;
      }
      const fill = simulateBuy(p.price_usd!, r.notional, p.liquidity_usd!, s);
      if (!fill.ok) {
        ev({ agent: "RISK", token_address: p.token_address, symbol: p.symbol, verdict: "reject", explanation: `Bloqueado en ejecución: ${fill.reason}.` });
        continue;
      }
      const agents = {
        SCOUT: { score: c.scout.score, txt: c.scout.explanation }, SECURITY: { score: c.security!.score, txt: c.security!.explanation },
        WHALE: { score: c.whale?.score, txt: c.whale?.explanation }, SNIPER: { score: c.sniper!.score, txt: c.sniper!.explanation },
        RISK: { notional: r.notional, size: r.sizeDetails }, NEXUS: { combined: r.combined, weights: WEIGHTS },
      };
      let reason = entryExplanation(c, r, fill.effective_price);
      if (explainer) {
        const t = await explainer.explain("entry", { token: p.symbol, score: r.combined, scout: c.scout.explanation, security: c.security!.explanation, whale: c.whale?.explanation, sniper: c.sniper!.explanation, riesgo_usd: r.sizeDetails.risk_usd, posicion_usd: r.notional });
        if (t) reason = t;
      }
      const posRow: Omit<Position, "id"> = {
        user_id: s.user_id, epoch: pf.epoch, token_address: p.token_address, symbol: p.symbol, name: p.name, pair_address: p.pair_address,
        dex_id: p.dex_id, opened_at: nowIso, entry_price: p.price_usd!, effective_entry_price: fill.effective_price, qty: fill.qty,
        capital_used: -fill.cash_delta, entry_fees_usd: fill.dex_fee_usd + fill.network_fee_usd, entry_slippage_usd: fill.slippage_usd,
        entry_liquidity_usd: p.liquidity_usd!, stop_price: p.price_usd! * (1 - s.stop_loss_pct / 100), take_profit_price: p.price_usd! * (1 + s.take_profit_pct / 100),
        highest_price: p.price_usd!, last_price: p.price_usd!, last_price_at: nowIso, last_liquidity_usd: p.liquidity_usd!, entry_reason: reason, agents,
      };
      const created = await store.openPosition(posRow, fill.cash_delta, tickId);
      open.push(created);
      cash += fill.cash_delta;
      opened++;
      ev({ agent: "NEXUS", token_address: p.token_address, symbol: p.symbol, score: r.combined, verdict: "approve", explanation: reason, data: { fill } });
    }
  } else if (s.system_state === "paused") {
    ev({ agent: "NEXUS", verdict: "info", explanation: "Sistema en pausa: no abro posiciones nuevas, EXIT sigue gestionando las abiertas." });
  }

  const posValue2 = open.reduce((a, p) => a + p.qty * (live.get(p.pair_address)?.price_usd ?? p.last_price ?? p.entry_price), 0);
  await store.maybeInsertSnapshot(s.user_id, pf.epoch, cash + posValue2, cash, posValue2);
  return { opened, closed };
}
