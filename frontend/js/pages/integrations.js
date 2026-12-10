// Integraciones: estado de DexScreener, RugCheck, Groq, Supabase y cron, con requisitos claros.
import { $, ago, esc, toast } from "../ui.js";
import { callFn } from "../app.js";

const INFO = {
  dexscreener: { t: "DexScreener", d: "Datos de mercado reales: tokens nuevos, precio, volumen, liquidez, transacciones y edad del par.", req: "Nada: API pública gratuita. Se usa desde el motor (servidor) y desde tu navegador para el PnL en vivo." },
  rugcheck: { t: "RugCheck", d: "Seguridad del token: mint/freeze authority, LP bloqueada, concentración de holders, riesgos.", req: "Nada: API pública gratuita. Si no responde, SECURITY reporta “sin datos” y RISK bloquea la operación." },
  groq: { t: "Groq (IA)", d: "Redacta explicaciones de trades aprobados/cerrados, el chat y el informe diario. Nunca decide ni cambia reglas.", req: "Opcional. Creá una key gratis en console.groq.com y corré: supabase secrets set GROQ_API_KEY=… (modelo por defecto openai/gpt-oss-20b, tope 800 llamadas/día)." },
  supabase: { t: "Supabase", d: "Base de datos, login, funciones y tiempo real.", req: "Proyecto gratis + migraciones SQL aplicadas + funciones desplegadas." },
  cron: { t: "Cron 24/7", d: "pg_cron llama a engine-tick cada 2 minutos aunque la app esté cerrada, y genera el informe diario.", req: "Guardar nexus_project_url y nexus_cron_secret en Vault, setear CRON_SECRET en las funciones y correr la migración de cron." },
};

export async function render(page, { sb }) {
  page.innerHTML = `<div class="topbar"><h1>Integraciones</h1><button class="btn primary" id="chk">Verificar ahora</button></div><div class="grid g2" id="list"></div>`;
  function paint(rows) {
    const by = Object.fromEntries((rows ?? []).map((r) => [r.name, r]));
    $("#list").innerHTML = Object.entries(INFO).map(([k, i]) => {
      const r = by[k];
      const st = !r ? `<span class="pill">sin verificar</span>` : r.ok ? `<span class="pill ok">● operativo</span>` : `<span class="pill bad">● con problemas</span>`;
      const extra = k === "groq" && r?.details ? `<div class="mono muted" style="font-size:11px">modelo ${esc(r.details.model)} · usadas hoy ${r.details.used_today ?? 0}/${r.details.daily_limit ?? 800}</div>` :
        k === "cron" && r?.details?.jobs ? `<div class="mono muted" style="font-size:11px">${r.details.jobs.map((j) => `${esc(j.jobname)} (${esc(j.schedule)}) ${j.active ? "activo" : "inactivo"} · último: ${esc(j.last_status ?? "—")}`).join("<br>") || "sin jobs"}</div>` : "";
      return `<div class="card"><h3>${i.t} ${st}</h3><p style="font-size:13px;margin-top:0">${esc(i.d)}</p>
        ${r ? `<div class="mono muted" style="font-size:11px">verificado ${ago(r.last_checked_at)}${r.latency_ms ? ` · ${r.latency_ms} ms` : ""}${r.last_ok_at ? ` · último OK ${ago(r.last_ok_at)}` : ""}</div>` : ""}
        ${r?.last_error ? `<div class="neg" style="font-size:12px;margin-top:6px">${esc(r.last_error)}</div>` : ""}${extra}
        <div class="field" style="margin-top:10px"><label>Para activarlo</label><div style="font-size:12px;line-height:1.5">${esc(i.req)}</div></div></div>`;
    }).join("");
  }
  const { data } = await sb.from("integration_status").select("*");
  paint(data);
  $("#chk").addEventListener("click", async (e) => {
    e.target.disabled = true;
    try { const r = await callFn("integrations-status", {}); paint(r.integrations); toast("Integraciones verificadas."); }
    catch (err) { toast(err.message, true); }
    finally { e.target.disabled = false; }
  });
}
