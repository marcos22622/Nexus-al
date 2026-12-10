// Tests deterministas de las reglas duras (RISK, EXIT, sizing, simulación).
// Los pares de abajo son FIXTURES de test (no se muestran nunca en la app): sirven para forzar cada regla.
// Uso: deno test tests/risk_rules_test.ts
import { assert, assertEquals } from "jsr:@std/assert@1";
import { riskCheck } from "../supabase/functions/_shared/engine/nexus.ts";
import { exitAgent, scout, security, sniper, whale } from "../supabase/functions/_shared/engine/agents.ts";
import { simulateBuy, simulateSell, sizePosition } from "../supabase/functions/_shared/engine/sim.ts";
import { DEFAULT_SETTINGS, type Candidate, type MarketPair, type Position, type SecurityReport, type Settings } from "../supabase/functions/_shared/engine/types.ts";

const S: Settings = { ...DEFAULT_SETTINGS, user_id: "t", system_state: "running" };
const now = Date.now();
const fixturePair = (o: Partial<MarketPair> = {}): MarketPair => ({
  token_address: "FIXTURE111", symbol: "FIX", name: "fixture", pair_address: "PAIR111", dex_id: "raydium", url: "",
  price_usd: 0.001, liquidity_usd: 100000, fdv: 1e6, pair_created_at: now - 3 * 3600_000,
  volume: { m5: 4000, h1: 40000, h6: 100000, h24: 200000 },
  price_change: { m5: 3, h1: 15, h6: 30, h24: 50 },
  txns: { m5: { buys: 40, sells: 20 }, h1: { buys: 400, sells: 250 }, h24: { buys: 2000, sells: 1500 } },
  boosted: false, fetched_at: new Date().toISOString(), ...o,
});
const safeReport = (o: Partial<SecurityReport> = {}): SecurityReport => ({
  token_address: "FIXTURE111", ok: true, mint_authority: null, freeze_authority: null, rugged: false, score_normalised: 5,
  lp_locked_pct: 100, top10_holders_pct: 18, top1_holder_pct: 4, total_holders: 3000, danger_risks: [], warn_risks: [], fetched_at: new Date().toISOString(), ...o,
});
function cand(p = fixturePair(), r: SecurityReport | undefined = safeReport(), s = S): Candidate {
  return { pair: p, scout: scout(p, s, now), sniper: sniper(p), whale: whale(p, r), security: r ? security(r, s) : security(undefined, s), securityReport: r };
}
const base = (c: Candidate, o: Partial<Parameters<typeof riskCheck>[0]> = {}) =>
  riskCheck({ settings: S, equity: 50, cash: 50, openPositions: [], recentlyClosed: [], halted: false, candidate: c, ...o });

Deno.test("aprueba un candidato sano y dimensiona por stop (1% de 50 = US$0.50 de riesgo)", () => {
  const r = base(cand());
  assert(r.approved, r.blocks.join("; "));
  assert(r.notional > 3 && r.notional < 7, `notional ${r.notional}`);
  assertEquals(Math.round(r.sizeDetails.risk_usd * 100) / 100, 0.5);
});
Deno.test("bloquea sin datos de RugCheck", () => {
  const r = base(cand(fixturePair(), { ...safeReport(), ok: false, error: "timeout" }));
  assert(!r.approved && r.blocks.some((b) => b.includes("sin datos de seguridad")));
});
Deno.test("bloquea mint authority activa", () => {
  const r = base(cand(fixturePair(), safeReport({ mint_authority: "X" })));
  assert(!r.approved && r.blocks.includes("SECURITY no aprobó"));
});
Deno.test("bloquea sin precio (nunca inventa)", () => {
  const r = base(cand(fixturePair({ price_usd: null })));
  assert(!r.approved && r.blocks.some((b) => b.includes("sin datos de precio")));
});
Deno.test("bloquea con 3 posiciones abiertas", () => {
  const pos = { token_address: "OTHER" } as Position;
  const r = base(cand(), { openPositions: [pos, pos, pos] });
  assert(!r.approved && r.blocks.some((b) => b.includes("3/3")));
});
Deno.test("bloquea por pérdida diaria", () => {
  const r = base(cand(), { halted: true });
  assert(!r.approved && r.blocks.some((b) => b.includes("pérdida diaria")));
});
Deno.test("bloquea cuando el impacto es alto (pool chico)", () => {
  const s = { ...S, min_liquidity_usd: 100, max_liquidity_share_pct: 100 };
  const p = fixturePair({ liquidity_usd: 600 });
  const r = riskCheck({ settings: s, equity: 50, cash: 50, openPositions: [], recentlyClosed: [], halted: false, candidate: cand(p, safeReport(), s) });
  assert(!r.approved && r.blocks.some((b) => b.includes("impacto")), r.blocks.join("; "));
});
Deno.test("bloquea si las fees fijas se comen el riesgo", () => {
  const s = { ...S, network_fee_usd: 0.3 };
  const r = riskCheck({ settings: s, equity: 50, cash: 50, openPositions: [], recentlyClosed: [], halted: false, candidate: cand(fixturePair(), safeReport(), s) });
  assert(!r.approved && r.blocks.some((b) => b.includes("fees de red")), r.blocks.join("; "));
});
Deno.test("pausado no abre posiciones", () => {
  const r = riskCheck({ settings: { ...S, system_state: "paused" }, equity: 50, cash: 50, openPositions: [], recentlyClosed: [], halted: false, candidate: cand() });
  assert(!r.approved);
});
Deno.test("simulación: comprar y vender al mismo precio pierde fees+slippage", () => {
  const b = simulateBuy(0.001, 5, 100000, S);
  const sl = simulateSell(0.001, b.qty, 100000, S);
  const pnl = sl.cash_delta + b.cash_delta;
  assert(pnl < 0 && pnl > -0.1, `pnl ${pnl}`);
});
Deno.test("sizing respeta cash (sin apalancamiento)", () => {
  const z = sizePosition(50, 2, 0.001, 1e6, S);
  assert(z.notional <= 2);
});
const mkPos = (o: Partial<Position> = {}): Position => ({
  id: "p", user_id: "t", epoch: 1, token_address: "FIXTURE111", symbol: "FIX", name: "", pair_address: "PAIR111", dex_id: "", opened_at: new Date(now - 10 * 60000).toISOString(),
  entry_price: 1, effective_entry_price: 1.01, qty: 5, capital_used: 5.1, entry_fees_usd: 0.03, entry_slippage_usd: 0.02, entry_liquidity_usd: 100000,
  stop_price: 0.92, take_profit_price: 1.2, highest_price: 1, last_price: 1, last_price_at: null, last_liquidity_usd: 100000, entry_reason: "", agents: {}, ...o,
});
Deno.test("EXIT: stop loss, take profit, trailing, time stop, sin datos", () => {
  assertEquals(exitAgent(mkPos(), fixturePair({ price_usd: 0.9 }), S, "running", now).action, "close");
  assert(exitAgent(mkPos(), fixturePair({ price_usd: 1.25 }), S, "running", now).reason.startsWith("take profit"));
  assert(exitAgent(mkPos({ highest_price: 1.15 }), fixturePair({ price_usd: 1.07 }), S, "running", now).reason.startsWith("trailing"));
  assert(exitAgent(mkPos({ opened_at: new Date(now - 300 * 60000).toISOString() }), fixturePair({ price_usd: 1.01 }), S, "running", now).reason.startsWith("time stop"));
  assertEquals(exitAgent(mkPos(), fixturePair({ price_usd: null }), S, "running", now).action, "no_data");
  assertEquals(exitAgent(mkPos(), fixturePair({ price_usd: 1.02 }), S, "running", now).action, "hold");
  assert(exitAgent(mkPos(), fixturePair({ price_usd: 1.02 }), S, "stopped", now).reason.includes("detenido"));
});
