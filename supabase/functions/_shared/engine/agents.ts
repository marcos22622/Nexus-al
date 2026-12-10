// Los seis agentes de NEXUS como módulos deterministas: cada uno devuelve score 0..100 + explicación.
// No hay IA acá. Si falta un dato, el agente lo dice ("sin datos") y no aprueba.
import type { AgentResult, MarketPair, Position, SecurityReport, Settings, SystemState } from "./types.ts";

const clamp = (x: number, a = 0, b = 100) => Math.max(a, Math.min(b, x));
const fmtUsd = (x: number | null | undefined) =>
  x === null || x === undefined ? "s/d" : x >= 1e6 ? `US$${(x / 1e6).toFixed(2)}M` : x >= 1e3 ? `US$${(x / 1e3).toFixed(1)}k` : `US$${x.toFixed(2)}`;
const pct = (x: number | null | undefined, d = 1) => (x === null || x === undefined ? "s/d" : `${x > 0 ? "+" : ""}${x.toFixed(d)}%`);

export function pairAgeMinutes(p: MarketPair, now = Date.now()): number | null {
  return p.pair_created_at ? (now - p.pair_created_at) / 60000 : null;
}

// ───────────────────────────── SCOUT ─────────────────────────────
export function scout(p: MarketPair, s: Settings, now = Date.now()): AgentResult {
  const fails: string[] = [];
  if (p.price_usd === null || p.price_usd <= 0) fails.push("sin precio");
  if (p.liquidity_usd === null) fails.push("sin dato de liquidez");
  else if (p.liquidity_usd < s.min_liquidity_usd) fails.push(`liquidez ${fmtUsd(p.liquidity_usd)} < mínimo ${fmtUsd(s.min_liquidity_usd)}`);
  if (p.volume.h1 === null) fails.push("sin volumen 1h");
  else if (p.volume.h1 < s.min_volume_h1_usd) fails.push(`volumen 1h ${fmtUsd(p.volume.h1)} < mínimo ${fmtUsd(s.min_volume_h1_usd)}`);
  const age = pairAgeMinutes(p, now);
  if (age === null) fails.push("sin fecha de creación del par");
  else if (age < s.min_pair_age_minutes) fails.push(`par muy nuevo (${age.toFixed(0)} min)`);
  else if (age > s.max_pair_age_hours * 60) fails.push(`par viejo (${(age / 60).toFixed(0)} h)`);

  const liq = p.liquidity_usd ?? 0, vol = p.volume.h1 ?? 0;
  const liqScore = clamp((Math.log10(Math.max(liq, 1)) - 4) * 40); // 10k→0, 100k→40, 1M→80
  const turnover = liq > 0 ? vol / liq : 0; // rotación 1h
  const turnScore = clamp(turnover * 60, 0, 40);
  const score = clamp(liqScore * 0.6 + turnScore + (p.boosted ? 5 : 0) + 15);
  const noData = p.price_usd === null || p.liquidity_usd === null || p.volume.h1 === null;
  return {
    agent: "SCOUT",
    score: Math.round(score),
    pass: fails.length === 0,
    noData,
    explanation: fails.length
      ? `${p.symbol}: descartado (${fails.join("; ")}).`
      : `${p.symbol}: liquidez ${fmtUsd(liq)}, vol 1h ${fmtUsd(vol)} (rotación ${(turnover * 100).toFixed(0)}%), edad ${age!.toFixed(0)} min${p.boosted ? ", con boost pago en DexScreener" : ""}.`,
    data: { liquidity_usd: p.liquidity_usd, volume_h1: p.volume.h1, age_min: age, turnover_h1: turnover, boosted: p.boosted, dex: p.dex_id },
  };
}

// ──────────────────────────── SECURITY ───────────────────────────
export function security(r: SecurityReport | undefined, s: Settings): AgentResult {
  if (!r || !r.ok) {
    return { agent: "SECURITY", score: 0, pass: false, noData: true, explanation: `Sin datos de RugCheck (${r?.error ?? "no consultado"}): no se puede validar el token.` };
  }
  const hard: string[] = [];
  const notes: string[] = [];
  let score = 100 - (r.score_normalised ?? 40);
  if (r.mint_authority) hard.push("mint authority activa (pueden emitir más tokens)");
  if (r.freeze_authority) hard.push("freeze authority activa (pueden congelar tu saldo)");
  if (r.rugged) hard.push("RugCheck lo marca como RUGGED");
  if (r.danger_risks.length) hard.push(`riesgos graves: ${r.danger_risks.slice(0, 3).join(", ")}`);
  if (r.top10_holders_pct !== null && r.top10_holders_pct > 50) hard.push(`top 10 holders con ${r.top10_holders_pct.toFixed(1)}%`);
  if (r.lp_locked_pct === null) { score -= 25; notes.push("sin dato de LP bloqueada"); }
  else if (r.lp_locked_pct < 50) hard.push(`LP bloqueada solo ${r.lp_locked_pct.toFixed(0)}%`);
  else if (r.lp_locked_pct < 90) { score -= 15; notes.push(`LP bloqueada ${r.lp_locked_pct.toFixed(0)}%`); }
  else notes.push(`LP bloqueada/quemada ${r.lp_locked_pct.toFixed(0)}%`);
  if (r.top10_holders_pct === null) { score -= 20; notes.push("sin dato de holders"); }
  else if (r.top10_holders_pct > 30) { score -= 20; notes.push(`top10 holders ${r.top10_holders_pct.toFixed(1)}%`); }
  else notes.push(`top10 holders ${r.top10_holders_pct.toFixed(1)}%`);
  score -= 5 * r.warn_risks.length;
  if (r.warn_risks.length) notes.push(`avisos: ${r.warn_risks.slice(0, 3).join(", ")}`);
  score = Math.round(clamp(hard.length ? Math.min(score, 20) : score));
  const pass = hard.length === 0 && score >= s.min_security_score;
  return {
    agent: "SECURITY",
    score,
    pass,
    explanation: hard.length
      ? `BLOQUEO: ${hard.join("; ")}.`
      : `${pass ? "OK" : "Score insuficiente"} (${score}/${s.min_security_score} mín.): mint y freeze revocadas; ${notes.join("; ")}.`,
    data: { ...r },
  };
}

// ───────────────────────────── WHALE ─────────────────────────────
// APROXIMACIÓN: sin indexador on-chain pago no vemos wallets individuales. Inferimos flujo grande con
// tamaño promedio de trade, aceleración de volumen y proporción compras/ventas de DexScreener,
// más concentración de holders de RugCheck.
export function whale(p: MarketPair, r?: SecurityReport): AgentResult {
  const h1 = p.txns.h1, m5 = p.txns.m5;
  if (!h1 || p.volume.h1 === null || h1.buys + h1.sells === 0) {
    return { agent: "WHALE", score: 0, pass: false, noData: true, explanation: `${p.symbol}: sin datos de transacciones 1h (aproximación imposible).` };
  }
  const n1 = h1.buys + h1.sells;
  const avgTrade = p.volume.h1 / n1;
  const buyRatio = h1.buys / n1;
  const netFlowEst = p.volume.h1 * (buyRatio - 0.5) * 2; // estimación grosera de flujo neto
  const accel = p.volume.m5 !== null && p.volume.h1 > 0 ? (p.volume.m5 * 12) / p.volume.h1 : null;
  const m5Ratio = m5 && m5.buys + m5.sells > 0 ? m5.buys / (m5.buys + m5.sells) : null;
  let score = 50;
  score += (buyRatio - 0.5) * 120; // ±60
  if (avgTrade > 300) score += 10;
  if (avgTrade > 1000) score += 5;
  if (accel !== null) score += clamp((accel - 1) * 15, -15, 15);
  const notes: string[] = [];
  if (r?.top1_holder_pct != null && r.top1_holder_pct > 15) { score -= 20; notes.push(`un holder concentra ${r.top1_holder_pct.toFixed(1)}%`); }
  if (r?.top10_holders_pct != null && r.top10_holders_pct > 35) { score -= 10; notes.push(`top10 ${r.top10_holders_pct.toFixed(1)}%`); }
  score = Math.round(clamp(score));
  const dir = netFlowEst > 0 ? "entrada" : "salida";
  return {
    agent: "WHALE",
    score,
    pass: score >= 45,
    explanation: `[aproximación] ${p.symbol}: compras ${(buyRatio * 100).toFixed(0)}% de ${n1} txns 1h, trade promedio ${fmtUsd(avgTrade)}, flujo neto estimado de ${dir} ${fmtUsd(Math.abs(netFlowEst))}${accel !== null ? `, aceleración de volumen x${accel.toFixed(2)}` : ""}${notes.length ? "; " + notes.join("; ") : ""}.`,
    data: { approximation: true, buy_ratio_h1: buyRatio, buy_ratio_m5: m5Ratio, avg_trade_usd: avgTrade, net_flow_est_usd: netFlowEst, volume_accel: accel },
  };
}

// ───────────────────────────── SNIPER ────────────────────────────
export function sniper(p: MarketPair): AgentResult {
  const c5 = p.price_change.m5, c1 = p.price_change.h1, m5 = p.txns.m5;
  if (c5 === null || c1 === null || !m5 || m5.buys + m5.sells === 0) {
    return { agent: "SNIPER", score: 0, pass: false, noData: true, explanation: `${p.symbol}: sin datos de 5 min (precio/txns): no hay señal de entrada.` };
  }
  const n5 = m5.buys + m5.sells;
  const br = m5.buys / n5;
  let score = 0;
  const why: string[] = [];
  if (c5 >= 1 && c5 <= 12) { score += 30; why.push(`momentum 5m sano ${pct(c5)}`); }
  else if (c5 > 0 && c5 < 1) { score += 15; why.push(`momentum 5m leve ${pct(c5)}`); }
  else if (c5 > 12) { score += 8; why.push(`5m muy estirado ${pct(c5)} (persecución)`); }
  else why.push(`5m negativo ${pct(c5)}`);
  if (c1 >= 3 && c1 <= 80) { score += 25; why.push(`tendencia 1h ${pct(c1)}`); }
  else if (c1 > 80 && c1 <= 200) { score += 10; why.push(`1h extendido ${pct(c1)}`); }
  else why.push(`1h fuera de rango ${pct(c1)}`);
  if (br >= 0.6) { score += 25; why.push(`compras ${(br * 100).toFixed(0)}% en 5m`); }
  else if (br >= 0.52) { score += 15; why.push(`compras ${(br * 100).toFixed(0)}% en 5m`); }
  else why.push(`presión vendedora (${(br * 100).toFixed(0)}% compras 5m)`);
  if (n5 >= 20) score += 20; else if (n5 >= 8) score += 10;
  score = Math.round(clamp(score));
  // No perseguimos velas: más de +15% en 5 min se considera tarde para entrar.
  const pass = score >= 55 && c5 > 0 && c5 <= 15 && br >= 0.5 && c1 < 300;
  return {
    agent: "SNIPER",
    score,
    pass,
    explanation: `${p.symbol}: ${pass ? "señal de entrada" : "sin señal"} — ${why.join(", ")}, ${n5} txns 5m.`,
    data: { change_m5: c5, change_h1: c1, buy_ratio_m5: br, txns_m5: n5 },
  };
}

// ────────────────────────────── EXIT ─────────────────────────────
export interface ExitDecision {
  action: "hold" | "close" | "no_data";
  reason: string;
  price: number | null;
  liquidity: number | null;
  highest: number;
  pnl_pct_mark: number | null;
}

export function exitAgent(pos: Position, live: MarketPair | undefined, s: Settings, state: SystemState, now = Date.now()): ExitDecision {
  const price = live?.price_usd ?? null;
  const liq = live?.liquidity_usd ?? null;
  const heldMin = (now - Date.parse(pos.opened_at)) / 60000;
  if (price === null || price <= 0) {
    return { action: "no_data", reason: `sin datos de precio para ${pos.symbol}: se mantiene y se reintenta en el próximo ciclo`, price: null, liquidity: liq, highest: pos.highest_price, pnl_pct_mark: null };
  }
  const highest = Math.max(pos.highest_price, price);
  const chg = (price / pos.entry_price - 1) * 100;
  const base = { price, liquidity: liq, highest, pnl_pct_mark: chg };
  if (state === "stopped") return { action: "close", reason: "sistema detenido por el usuario: cierre a mercado", ...base };
  if (liq !== null && pos.entry_liquidity_usd > 0 && liq < pos.entry_liquidity_usd * 0.3) {
    return { action: "close", reason: `salida de emergencia: la liquidez cayó a ${fmtUsd(liq)} (${((liq / pos.entry_liquidity_usd) * 100).toFixed(0)}% de la de entrada)`, ...base };
  }
  if (price <= pos.stop_price) return { action: "close", reason: `stop loss: precio ${pct(chg)} vs entrada (stop -${s.stop_loss_pct}%)`, ...base };
  if (price >= pos.take_profit_price) return { action: "close", reason: `take profit: precio ${pct(chg)} vs entrada (objetivo +${s.take_profit_pct}%)`, ...base };
  const activated = highest >= pos.entry_price * (1 + s.trailing_activation_pct / 100);
  if (activated && price <= highest * (1 - s.trailing_stop_pct / 100)) {
    return { action: "close", reason: `trailing stop: cayó ${(100 * (1 - price / highest)).toFixed(1)}% desde el máximo (${pct((highest / pos.entry_price - 1) * 100)})`, ...base };
  }
  if (heldMin >= s.time_stop_minutes) return { action: "close", reason: `time stop: ${heldMin.toFixed(0)} min abierta sin alcanzar objetivo (${pct(chg)})`, ...base };
  return { action: "hold", reason: `${pos.symbol} ${pct(chg)} (máx ${pct((highest / pos.entry_price - 1) * 100)}), ${heldMin.toFixed(0)}/${s.time_stop_minutes} min${activated ? ", trailing activo" : ""}`, ...base };
}

export const fmt = { usd: fmtUsd, pct };
