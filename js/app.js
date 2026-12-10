// NEXUS AI — SPA (vanilla JS, sin build). Router por hash.
import { $, $$, esc, ICONS, toast } from "./ui.js";
import { renderSetup } from "./pages/setup.js";
import { renderAuth } from "./pages/auth.js";

const ROUTES = {
  dashboard: { title: "Dashboard", short: "Inicio", icon: "dash", load: () => import("./pages/dashboard.js") },
  historial: { title: "Historial", short: "Historial", icon: "hist", load: () => import("./pages/history.js") },
  chat: { title: "Chat NEXUS", short: "Chat", icon: "chat", load: () => import("./pages/chat.js") },
  informes: { title: "Informes", short: "Informes", icon: "rep", load: () => import("./pages/reports.js") },
  configuracion: { title: "Configuración", short: "Ajustes", icon: "cfg", load: () => import("./pages/settings.js") },
  integraciones: { title: "Integraciones", short: "Integr.", icon: "int", load: () => import("./pages/integrations.js") },
};

export const state = { sb: null, user: null, cleanup: null };

function configProblems() {
  const c = window.NEXUS_CONFIG;
  const p = [];
  if (window.NEXUS_CONFIG_MISSING || !c) { p.push("No existe frontend/config.js (copiá config.example.js como config.js)."); return p; }
  if (!c.SUPABASE_URL || /TU-PROYECTO/.test(c.SUPABASE_URL) || !/^https:\/\/.+/.test(c.SUPABASE_URL)) p.push("Falta SUPABASE_URL en config.js.");
  if (!c.SUPABASE_ANON_KEY || /TU-ANON/.test(c.SUPABASE_ANON_KEY)) p.push("Falta SUPABASE_ANON_KEY (anon public) en config.js.");
  if (c.SUPABASE_ANON_KEY && /service_role/.test(atobSafe(c.SUPABASE_ANON_KEY))) p.push("⚠️ Pusiste la service_role key en el frontend. Usá la anon key y rotá la service_role YA.");
  return p;
}
function atobSafe(k) { try { return atob(k.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")); } catch { return ""; } }

async function boot() {
  const root = $("#root");
  const problems = configProblems();
  if (problems.length) { renderSetup(root, problems); return; }
  let createClient;
  try {
    ({ createClient } = await import("https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm"));
  } catch {
    renderSetup(root, ["No se pudo cargar supabase-js desde el CDN (¿sin internet?)."]);
    return;
  }
  state.sb = createClient(window.NEXUS_CONFIG.SUPABASE_URL, window.NEXUS_CONFIG.SUPABASE_ANON_KEY, { auth: { persistSession: true, autoRefreshToken: true } });
  // Verificar que el esquema exista (migraciones aplicadas)
  const { data: { session } } = await state.sb.auth.getSession();
  state.user = session?.user ?? null;
  state.sb.auth.onAuthStateChange((_e, s) => {
    const had = Boolean(state.user);
    state.user = s?.user ?? null;
    if (had !== Boolean(state.user)) route();
  });
  window.addEventListener("hashchange", route);
  route();
}

function shell(active) {
  const nav = Object.entries(ROUTES).map(([k, r]) => `<a href="#/${k}" class="${k === active ? "active" : ""}">${ICONS[r.icon]}<span class="lg">${r.title}</span><span class="sh">${r.short}</span></a>`).join("");
  return `<div class="app">
    <aside class="side">
      <div class="brand"><span class="dot"></span><div>NEXUS<br><small>AI · PAPER TRADING</small></div></div>
      <nav class="nav">${nav}</nav>
      <div class="foot"><div class="muted">${esc(state.user?.email ?? "")}</div><button class="btn sm" id="logout">Cerrar sesión</button></div>
    </aside>
    <main id="page"></main>
  </div>`;
}

async function route() {
  const root = $("#root");
  if (state.cleanup) { try { state.cleanup(); } catch { /* noop */ } state.cleanup = null; }
  if (!state.user) { renderAuth(root, state.sb); return; }
  const key = (location.hash.replace(/^#\/?/, "") || "dashboard").split("?")[0];
  const r = ROUTES[key] ?? ROUTES.dashboard;
  root.innerHTML = shell(ROUTES[key] ? key : "dashboard");
  $("#logout").addEventListener("click", async () => { await state.sb.auth.signOut(); location.hash = ""; });
  const page = $("#page");
  page.innerHTML = `<div class="empty">Cargando…</div>`;
  try {
    const mod = await r.load();
    state.cleanup = (await mod.render(page, state)) || null;
  } catch (e) {
    console.error(e);
    const msg = String(e?.message || e);
    const schema = /relation|does not exist|schema cache|404/i.test(msg);
    page.innerHTML = `<div class="card"><h3>Error</h3><p>${esc(msg)}</p>${schema ? `<p class="muted">Parece que faltan las migraciones SQL en Supabase. Mirá el README, paso 2.</p>` : ""}</div>`;
  }
}

/** Llama a una Edge Function con la sesión del usuario. */
export async function callFn(name, body = {}) {
  const { data, error } = await state.sb.functions.invoke(name, { body });
  if (error) {
    let msg = error.message;
    try { const j = await error.context?.json?.(); if (j?.error) msg = j.error; } catch { /* noop */ }
    if (/Failed to send|fetch/i.test(msg)) msg = `No pude contactar la función "${name}". ¿Está desplegada? (README paso 4)`;
    throw new Error(msg);
  }
  return data;
}

window.addEventListener("unhandledrejection", (e) => toast(String(e.reason?.message || e.reason), true));
boot();
export { $$ };
