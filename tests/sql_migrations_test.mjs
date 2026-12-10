// Prueba las migraciones SQL (esquema, RLS, RPCs) en Postgres embebido (PGlite), con stubs mínimos
// de lo que Supabase ya trae (schema auth, roles, publicación realtime). pg_cron/pg_net/vault no se
// pueden probar acá (la migración de cron se valida solo en Supabase).
// Uso: npm i @electric-sql/pglite && node tests/sql_migrations_test.mjs
import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const dir = process.env.MIG_DIR || join(dirname(fileURLToPath(import.meta.url)), "..", "supabase", "migrations");
const db = new PGlite();
const ok = (c, m) => { if (!c) { console.error("FALLA:", m); process.exitCode = 1; } else console.log("ok -", m); };

await db.exec(`
  create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
  create schema auth;
  create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb default '{}'::jsonb);
  create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  grant usage on schema auth to authenticated, service_role; grant execute on function auth.uid() to authenticated, service_role;
  create publication supabase_realtime;
  grant usage on schema public to anon, authenticated, service_role;
  alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
  alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
`);
for (const f of ["20261210000001_schema.sql", "20261210000002_rls.sql"]) {
  await db.exec(readFileSync(join(dir, f), "utf8"));
  console.log("aplicada", f);
}
// Re-aplicar para verificar idempotencia
await db.exec(readFileSync(join(dir, "20261210000001_schema.sql"), "utf8"));
await db.exec(readFileSync(join(dir, "20261210000002_rls.sql"), "utf8"));
ok(true, "migraciones idempotentes (aplicadas dos veces)");

const A = "11111111-1111-1111-1111-111111111111", B = "22222222-2222-2222-2222-222222222222";
await db.exec(`insert into auth.users(id,email) values ('${A}','a@x.com'),('${B}','b@x.com')`);
const pf = await db.query(`select * from public.portfolios order by user_id`);
ok(pf.rows.length === 2 && Number(pf.rows[0].cash_usd) === 50, "alta de usuario crea portafolio con US$50");
const st = await db.query(`select system_state, risk_per_trade_pct, max_daily_loss_pct, max_open_positions from public.settings where user_id='${A}'`);
ok(st.rows[0].system_state === "stopped" && Number(st.rows[0].risk_per_trade_pct) === 1 && Number(st.rows[0].max_daily_loss_pct) === 3 && st.rows[0].max_open_positions === 3, "settings por defecto: 1% riesgo, 3% pérdida diaria, 3 posiciones, detenido");

// RPC de apertura (como service_role)
await db.exec(`set role service_role`);
const pos = {
  user_id: A, epoch: 1, token_address: "TokenAAA", symbol: "AAA", name: "a", pair_address: "PairAAA", dex_id: "raydium", opened_at: new Date().toISOString(),
  entry_price: 0.001, effective_entry_price: 0.00101, qty: 4900, capital_used: 5.02, entry_fees_usd: 0.0325, entry_slippage_usd: 0.02,
  entry_liquidity_usd: 50000, stop_price: 0.00092, take_profit_price: 0.0012, highest_price: 0.001, last_price: 0.001, last_price_at: new Date().toISOString(),
  last_liquidity_usd: 50000, entry_reason: "test", agents: { SCOUT: { score: 70 } },
};
const op = await db.query(`select * from public.engine_open_position($1::jsonb, $2)`, [JSON.stringify(pos), -5.02]);
ok(op.rows[0].id && op.rows[0].symbol === "AAA", "engine_open_position inserta posición");
const cash = (await db.query(`select cash_usd from public.portfolios where user_id='${A}'`)).rows[0].cash_usd;
ok(Math.abs(Number(cash) - 44.98) < 1e-9, "engine_open_position descuenta cash (44.98)");
let fail = false;
try { await db.query(`select * from public.engine_open_position($1::jsonb, $2)`, [JSON.stringify(pos), -100]); } catch { fail = true; }
ok(fail, "sin apalancamiento: cash negativo rechazado por CHECK");
const trade = { ...pos, position_id: op.rows[0].id, closed_at: new Date().toISOString(), exit_price: 0.0011, effective_exit_price: 0.00109, proceeds_usd: 5.3, fees_usd: 0.06, slippage_usd: 0.04, pnl_usd: 0.28, pnl_pct: 5.58, exit_reason: "take profit", explanation: "x", ai_explained: false };
await db.query(`select public.engine_close_position($1, $2::jsonb, $3)`, [op.rows[0].id, JSON.stringify(trade), 5.3]);
const after = (await db.query(`select cash_usd, realized_pnl from public.portfolios where user_id='${A}'`)).rows[0];
ok(Math.abs(Number(after.cash_usd) - 50.28) < 1e-9 && Math.abs(Number(after.realized_pnl) - 0.28) < 1e-9, "engine_close_position: cash 50.28 y PnL realizado 0.28");
ok((await db.query(`select count(*)::int n from public.trades`)).rows[0].n === 1, "trade registrado");
await db.query(`select public.engine_close_position($1, $2::jsonb, $3)`, [op.rows[0].id, JSON.stringify(trade), 5.3]);
ok((await db.query(`select count(*)::int n from public.trades`)).rows[0].n === 1, "cierre doble ignorado (idempotente)");
await db.exec(`insert into public.agent_events(user_id, agent, verdict, explanation) values ('${A}','NEXUS','info','evento A'),('${B}','NEXUS','info','evento B')`);
await db.query(`select public.engine_snapshot($1,1,50.28,50.28,0,10)`, [A]);
await db.query(`select public.engine_snapshot($1,1,50.30,50.30,0,10)`, [A]);
ok((await db.query(`select count(*)::int n from public.equity_snapshots`)).rows[0].n === 1, "snapshot cada 10 min como máximo");
const r1 = (await db.query(`select public.engine_begin_run() id`)).rows[0].id;
const r2 = (await db.query(`select public.engine_begin_run() id`)).rows[0].id;
ok(r1 && r2 === null, "engine_begin_run evita corridas superpuestas");
let takes = 0;
for (let i = 0; i < 5; i++) if ((await db.query(`select public.ai_budget_take(3) v`)).rows[0].v) takes++;
ok(takes === 3, "presupuesto diario de IA corta en el límite (3/5)");
await db.exec(`insert into public.rule_proposals(user_id,param,current_value,proposed_value,rationale) values ('${A}','approve_threshold','65','70','test'),('${A}','risk_per_trade_pct','1','50','fuera de rango'),('${A}','system_state','x','1','no permitido')`);
await db.exec(`reset role`);

// RLS: como usuario A
await db.exec(`set role authenticated; set request.jwt.claim.sub = '${A}'`);
const evA = await db.query(`select explanation from public.agent_events`);
ok(evA.rows.length === 1 && evA.rows[0].explanation === "evento A", "RLS: A solo ve sus eventos");
ok((await db.query(`select * from public.portfolios`)).rows.length === 1, "RLS: A solo ve su portafolio");
await db.exec(`update public.settings set system_state='running' where user_id in ('${A}','${B}')`);
await db.exec(`set request.jwt.claim.sub = '${B}'`);
ok((await db.query(`select system_state from public.settings`)).rows[0].system_state === "stopped", "RLS: A no puede cambiar settings de B");
await db.exec(`set request.jwt.claim.sub = '${A}'`);
ok((await db.query(`select system_state from public.settings`)).rows[0].system_state === "running", "A puede iniciar su sistema");
fail = false; try { await db.exec(`update public.portfolios set cash_usd = 1000000`); } catch { fail = true; }
ok(fail, "el usuario NO puede tocar su cash (sin permiso de UPDATE)");
fail = false; try { await db.exec(`insert into public.trades(user_id,token_address,symbol,opened_at,closed_at,capital_used,entry_price,exit_price,qty,proceeds_usd,fees_usd,slippage_usd,pnl_usd,pnl_pct) values ('${A}','x','x',now(),now(),1,1,1,1,1,0,0,999,999)`); } catch { fail = true; }
ok(fail, "el usuario NO puede insertar trades falsos");
fail = false; try { await db.exec(`update public.settings set risk_per_trade_pct = 50`); } catch { fail = true; }
ok(fail, "CHECK: riesgo por trade > 5% rechazado");
fail = false; try { await db.query(`select * from public.token_security_cache`); } catch { fail = true; }
ok(fail, "caché de seguridad no visible para usuarios");
fail = false; try { await db.query(`select public.engine_open_position('{}'::jsonb, 0)`); } catch { fail = true; }
ok(fail, "usuario no puede llamar RPCs del motor");
const props = (await db.query(`select id, param from public.rule_proposals order by param`)).rows;
const res = {};
for (const p of props) res[p.param] = (await db.query(`select public.decide_rule_proposal($1, true) r`, [p.id])).rows[0].r;
ok(res.approve_threshold === "aprobada", "propuesta válida aprobada por el usuario");
ok(res.risk_per_trade_pct.startsWith("valor fuera de rango"), "propuesta fuera de rango rechazada por CHECK");
ok(res.system_state === "parámetro no permitido", "propuesta de parámetro no permitido bloqueada");
ok(Number((await db.query(`select approve_threshold from public.settings`)).rows[0].approve_threshold) === 70, "settings actualizados tras aprobar (65→70)");
await db.exec(`reset role`);
console.log(process.exitCode ? "\nHAY FALLAS" : "\nTODOS LOS CHEQUEOS SQL PASARON");
