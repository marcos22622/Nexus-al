// Pantalla de configuración inicial: NO hay modo demo con datos falsos. Si falta config, explicamos qué falta.
import { esc } from "../ui.js";

export function renderSetup(root, problems) {
  root.innerHTML = `<div class="center"><div class="card setup">
    <div class="brand"><span class="dot"></span>NEXUS <small style="margin-left:6px">CONFIGURACIÓN</small></div>
    <p>NEXUS AI todavía no está conectado a un backend. No hay modo demo: el sistema solo muestra datos reales
    (DexScreener + RugCheck) procesados por tu propio proyecto Supabase.</p>
    <h3 style="color:var(--red)">Falta:</h3>
    <ul>${problems.map((p) => `<li>${esc(p)}</li>`).join("")}</ul>
    <h3>Pasos (todo en planes gratis)</h3>
    <ol>
      <li>Creá un proyecto gratis en <a href="https://supabase.com" target="_blank" rel="noopener">supabase.com</a>.</li>
      <li>En <b>SQL Editor</b> corré <code>supabase/migrations/…_schema.sql</code> y luego <code>…_rls.sql</code>.</li>
      <li>Desplegá las Edge Functions con la Supabase CLI y cargá los secrets (<code>CRON_SECRET</code>, opcional <code>GROQ_API_KEY</code>).</li>
      <li>Guardá en Vault <code>nexus_project_url</code> y <code>nexus_cron_secret</code> y corré <code>…_cron.sql</code>.</li>
      <li>Copiá <code>frontend/config.example.js</code> como <code>frontend/config.js</code> con tu <b>Project URL</b> y la <b>anon public key</b>.</li>
    </ol>
    <pre class="code">window.NEXUS_CONFIG = {
  SUPABASE_URL: "https://xxxx.supabase.co",
  SUPABASE_ANON_KEY: "eyJhbGciOi..."   // anon public, NUNCA service_role
};</pre>
    <p class="muted">El detalle completo está en el README. Cuando esté listo, recargá esta página.</p>
    <button class="btn primary" onclick="location.reload()">Recargar</button>
  </div></div>`;
}
