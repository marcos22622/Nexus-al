// Configuración: parámetros de riesgo, fees, filtros, propuestas de la IA y reinicio del capital virtual.
import { $, confirmDialog, esc, modal, toast } from "../ui.js";
import { callFn } from "../app.js";

const GROUPS = [
  ["Capital y riesgo", [
    ["initial_capital", "Capital inicial (US$)", 10, 100000, 1, "Se aplica al reiniciar el capital virtual."],
    ["risk_per_trade_pct", "Riesgo máximo por operación (% del equity)", 0.1, 5, 0.1, "Se arriesga este % hasta el stop, incluyendo fees y slippage."],
    ["max_daily_loss_pct", "Pérdida diaria máxima (%)", 0.5, 20, 0.5, "Al alcanzarla se frenan nuevas entradas hasta el día siguiente."],
    ["max_open_positions", "Posiciones simultáneas máx.", 1, 10, 1, ""],
  ]],
  ["Salidas (EXIT)", [
    ["stop_loss_pct", "Stop loss (%)", 1, 50, 0.5, "También define el tamaño de la posición."],
    ["take_profit_pct", "Take profit (%)", 2, 500, 1, ""],
    ["trailing_activation_pct", "Activar trailing al ganar (%)", 1, 500, 1, ""],
    ["trailing_stop_pct", "Trailing stop (% desde el máximo)", 1, 50, 0.5, ""],
    ["time_stop_minutes", "Time stop (minutos)", 10, 10080, 5, ""],
  ]],
  ["Costos de simulación", [
    ["dex_fee_pct", "Fee del DEX por lado (%)", 0, 5, 0.01, "Raydium/PumpSwap ≈ 0,25%."],
    ["network_fee_usd", "Fee de red + prioridad por transacción (US$)", 0, 5, 0.001, "Con US$50 este costo fijo pesa mucho: es realismo intencional."],
    ["latency_slippage_pct", "Slippage extra por latencia (% por lado)", 0, 10, 0.05, ""],
    ["max_price_impact_pct", "Impacto de precio máximo (%)", 0.05, 10, 0.05, "Se rechaza el trade si la orden mueve más el pool."],
    ["max_liquidity_share_pct", "Tamaño máx. vs liquidez del pool (%)", 0.01, 10, 0.01, ""],
  ]],
  ["Filtros de agentes", [
    ["min_liquidity_usd", "Liquidez mínima (US$)", 1000, 1e9, 1000, "SCOUT"],
    ["min_volume_h1_usd", "Volumen mínimo 1 h (US$)", 0, 1e9, 500, "SCOUT"],
    ["min_pair_age_minutes", "Edad mínima del par (min)", 0, 100000, 1, "SCOUT"],
    ["max_pair_age_hours", "Edad máxima del par (h)", 1, 8760, 1, "SCOUT"],
    ["min_security_score", "Score mínimo de seguridad", 0, 100, 1, "SECURITY (RugCheck)"],
    ["approve_threshold", "Umbral de aprobación NEXUS", 0, 100, 1, "Score combinado ponderado"],
  ]],
];

export async function render(page, { sb, user }) {
  const { data: s, error } = await sb.from("settings").select("*").eq("user_id", user.id).single();
  if (error) throw error;
  page.innerHTML = `<div class="topbar"><h1>Configuración</h1><span class="sim-badge">Reglas aplicadas por código</span></div>
    <div class="card" id="props" style="margin-bottom:14px"></div>
    <form id="f" class="grid g2">
      ${GROUPS.map(([g, fields]) => `<div class="card"><h3>${g}</h3>${fields.map(([k, l, min, max, step, hint]) => `
        <div class="field"><label for="${k}">${l}</label><input id="${k}" name="${k}" type="number" inputmode="decimal" min="${min}" max="${max}" step="${step}" value="${s[k]}">${hint ? `<div class="hint">${esc(hint)}</div>` : ""}</div>`).join("")}
        ${g === "Capital y riesgo" ? `<label style="display:flex;gap:8px;align-items:center;font-size:13px;color:var(--w)"><input type="checkbox" name="reinvest_profits" style="width:auto" ${s.reinvest_profits ? "checked" : ""}> Reinvertir ganancias (dimensionar sobre el equity actual)</label>
        <div class="field" style="margin-top:12px"><label>Zona horaria (día de trading)</label><input name="timezone" value="${esc(s.timezone)}"></div>` : ""}</div>`).join("")}
      <div class="span2" style="display:flex;gap:10px;flex-wrap:wrap"><button class="btn primary" type="submit">Guardar cambios</button><span class="muted" style="font-size:12px;align-self:center">Sin apalancamiento, siempre. Los límites de cada campo también los valida la base de datos.</span></div>
    </form>
    <div class="card" style="margin-top:14px;border-color:rgba(255,77,109,.35)"><h3>Zona de peligro</h3>
      <p class="muted" style="font-size:13px">Reiniciar el capital virtual descarta las posiciones abiertas, vuelve el balance al capital inicial y detiene el sistema. El historial anterior queda guardado aparte.</p>
      <button class="btn danger" id="reset">Reiniciar capital virtual</button></div>`;

  $("#f").addEventListener("submit", async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const patch = { reinvest_profits: fd.get("reinvest_profits") === "on", timezone: String(fd.get("timezone") || "America/Argentina/Buenos_Aires") };
    try { new Intl.DateTimeFormat("en-CA", { timeZone: patch.timezone }); } catch { toast("Zona horaria inválida (ej.: America/Argentina/Buenos_Aires)", true); return; }
    for (const [, fields] of GROUPS) for (const [k, , min, max] of fields) {
      const v = Number(fd.get(k));
      if (!Number.isFinite(v) || v < min || v > max) { toast(`Valor fuera de rango: ${k}`, true); return; }
      patch[k] = v;
    }
    if (patch.trailing_stop_pct >= patch.trailing_activation_pct + 50) { toast("El trailing stop es demasiado amplio.", true); return; }
    const { error: err } = await sb.from("settings").update(patch).eq("user_id", user.id);
    toast(err ? err.message : "Configuración guardada. Se aplica desde el próximo ciclo.", Boolean(err));
  });

  $("#reset").addEventListener("click", async () => {
    const ok = await confirmDialog("Reiniciar capital virtual", `Vas a volver a <b>US$ ${esc(s.initial_capital)}</b>, descartar posiciones abiertas y detener el sistema. ¿Seguro?`, "Sí, reiniciar", true);
    if (!ok) return;
    const m = modal(`<h3>Confirmación final</h3><p>Escribí <b>REINICIAR</b> para confirmar.</p><input id="cf" autocomplete="off"><div style="display:flex;gap:8px;justify-content:flex-end;margin-top:12px"><button class="btn" id="cx">Cancelar</button><button class="btn danger" id="go">Reiniciar</button></div>`);
    m.querySelector("#cx").onclick = () => m.remove();
    m.querySelector("#go").onclick = async () => {
      const v = m.querySelector("#cf").value.trim();
      if (v !== "REINICIAR") { toast("Escribí REINICIAR exactamente.", true); return; }
      try { const r = await callFn("reset-capital", { confirm: "REINICIAR" }); m.remove(); toast(`Capital reiniciado a US$ ${r.capital}.`); }
      catch (e) { toast(e.message, true); }
    };
  });

  async function loadProps() {
    const { data } = await sb.from("rule_proposals").select("*").eq("user_id", user.id).order("created_at", { ascending: false }).limit(20);
    const pend = (data ?? []).filter((p) => p.status === "pending");
    const done = (data ?? []).filter((p) => p.status !== "pending").slice(0, 5);
    $("#props").innerHTML = `<h3>Propuestas de NEXUS <span class="pill ${pend.length ? "ok" : ""}">${pend.length} pendientes</span></h3>
      <p class="muted" style="font-size:12px;margin-top:0">La IA y el informe diario solo pueden <b>proponer</b> cambios de reglas. Nada cambia sin tu aprobación.</p>
      ${pend.map((p) => `<div class="ev" style="margin-bottom:8px"><span class="tag">${esc(p.source)}</span><div><b class="mono">${esc(p.param)}</b>: ${esc(p.current_value)} → <b class="mono pos">${esc(p.proposed_value)}</b><div class="muted" style="font-size:12px;margin:4px 0">${esc(p.rationale)}</div>
        <button class="btn sm primary" data-a="1" data-id="${p.id}">Aprobar</button> <button class="btn sm" data-a="0" data-id="${p.id}">Rechazar</button></div></div>`).join("")}
      ${done.map((p) => `<div class="muted" style="font-size:12px">${esc(p.param)} → ${esc(p.proposed_value)}: ${esc(p.status)}</div>`).join("")}
      ${!pend.length && !done.length ? `<div class="empty">Sin propuestas por ahora.</div>` : ""}`;
    $("#props").querySelectorAll("button[data-id]").forEach((b) => b.addEventListener("click", async () => {
      const { data: r, error: err } = await sb.rpc("decide_rule_proposal", { p_id: b.dataset.id, p_approve: b.dataset.a === "1" });
      toast(err ? err.message : `Propuesta ${r}.`, Boolean(err) || !/aprobada|rechazada/.test(r));
      if (!err && r === "aprobada") { location.reload(); return; }
      loadProps();
    }));
  }
  await loadProps();
}
