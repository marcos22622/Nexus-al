// Corre el motor REAL contra las APIs públicas en vivo de DexScreener y RugCheck, con un store en memoria.
// Uso:  deno run --allow-net tests/engine_live_test.ts
// Sin Supabase, sin Groq, sin wallets: solo prueba que los datos reales fluyen y que RISK decide.
import { MemoryStore } from "./memory_store.ts";
import { runTick, scanMarket, riskCheck, combinedScore } from "../supabase/functions/_shared/engine/nexus.ts";
import { security } from "../supabase/functions/_shared/engine/agents.ts";
import { DEFAULT_SETTINGS, type Settings } from "../supabase/functions/_shared/engine/types.ts";

const store = new MemoryStore();
const userA: Settings = { ...DEFAULT_SETTINGS, user_id: "user-default", system_state: "running" };
// Usuario B con filtros más laxos para que, si el mercado lo permite, se vea una aprobación real.
const userB: Settings = { ...DEFAULT_SETTINGS, user_id: "user-laxo", system_state: "running", min_liquidity_usd: 8000, min_volume_h1_usd: 3000, approve_threshold: 55, min_security_score: 55, max_pair_age_hours: 24 * 30 };
store.addUser(userA);
store.addUser(userB);

console.log("== Escaneo de mercado en vivo ==");
const scan = await scanMarket(store, userB);
console.log(`Tokens escaneados: ${scan.pairs.length}`);
for (const c of scan.candidates.slice(0, 30)) {
  const p = c.pair;
  console.log(`- ${p.symbol.padEnd(10)} ${p.token_address.slice(0, 8)}… dex=${p.dex_id.padEnd(9)} precio=${p.price_usd} liq=${p.liquidity_usd?.toFixed(0)} vol1h=${p.volume.h1?.toFixed(0)} ch5m=${p.price_change.m5} | SCOUT ${c.scout.score} ${c.scout.pass ? "OK" : "x"} | SNIPER ${c.sniper ? c.sniper.score + (c.sniper.pass ? " OK" : " x") : "-"}${c.securityReport ? ` | RugCheck ok=${c.securityReport.ok} mint=${c.securityReport.mint_authority ? "ACTIVA" : "null"} freeze=${c.securityReport.freeze_authority ? "ACTIVA" : "null"} LP=${c.securityReport.lp_locked_pct} top10=${c.securityReport.top10_holders_pct?.toFixed(1)}%` : ""}`);
}
console.log("Salud:", JSON.stringify(scan.health));

console.log("\n== Decisiones RISK sobre candidatos reales (usuario laxo) ==");
const pf = store.portfolios.get("user-laxo")!;
for (const c of scan.candidates.filter((c) => c.securityReport)) {
  c.security = security(c.securityReport, userB);
  const r = riskCheck({ settings: userB, equity: pf.cash_usd, cash: pf.cash_usd, openPositions: [], recentlyClosed: [], halted: false, candidate: c });
  console.log(`${c.pair.symbol}: combinado=${combinedScore(c)} -> ${r.approved ? `APROBADO posición US$${r.notional}` : "RECHAZADO: " + r.blocks.join("; ")}`);
  console.log(`   SECURITY: ${c.security.explanation}`);
  console.log(`   WHALE: ${c.whale?.explanation}`);
}

console.log("\n== Tick completo (2 usuarios) ==");
const sum = await runTick(store, null, { log: console.log });
console.log(JSON.stringify({ ...sum, health: sum.health.map((h) => `${h.name}:${h.ok ? "ok" : "ERROR " + h.error}`) }, null, 1));
for (const [uid, p] of store.portfolios) {
  const pos = store.positions.filter((x) => x.user_id === uid);
  console.log(`${uid}: cash=${p.cash_usd.toFixed(4)} posiciones=${pos.length} ${pos.map((x) => `${x.symbol} US$${x.capital_used.toFixed(2)} qty=${x.qty.toFixed(2)} entrada=${x.entry_price} efectiva=${x.effective_entry_price.toPrecision(5)} fees=${x.entry_fees_usd.toFixed(4)} slip=${x.entry_slippage_usd.toFixed(4)}`).join(" | ")}`);
}
console.log("\nÚltimos eventos de agentes:");
for (const e of store.events.slice(-14)) console.log(`[${e.user_id}] ${e.agent} ${e.verdict} ${e.symbol ?? ""}: ${e.explanation.slice(0, 220)}`);

if (store.positions.length) {
  console.log("\n== Segundo tick 60 s después (EXIT con precios reales de las posiciones abiertas) ==");
  await new Promise((r) => setTimeout(r, 60000));
  const s2 = await runTick(store, null);
  console.log(`abiertas=${store.positions.length} cerradas=${s2.closed}`);
  for (const e of store.events.filter((e) => e.agent === "EXIT").slice(-6)) console.log(`EXIT ${e.verdict} ${e.symbol}: ${e.explanation}`);
}
