// Historial de operaciones con filtros y detalle (agentes participantes, fees, slippage, motivos).
import { $, cls, dt, esc, modal, pct, price, short, usd } from "../ui.js";

export async function render(page, { sb, user }) {
  const { data: pf } = await sb.from("portfolios").select("epoch").eq("user_id", user.id).single();
  page.innerHTML = `
  <div class="topbar"><h1>Historial de operaciones</h1><span class="sim-badge">Simulación</span></div>
  <div class="card" style="margin-bottom:14px">
    <div class="grid g4">
      <div class="field"><label>Token</label><input id="f-q" placeholder="Símbolo o dirección"></div>
      <div class="field"><label>Resultado</label><select id="f-r"><option value="">Todos</option><option value="win">Ganadoras</option><option value="loss">Perdedoras</option></select></div>
      <div class="field"><label>Motivo de salida</label><select id="f-x"><option value="">Todos</option><option>take profit</option><option>stop loss</option><option>trailing stop</option><option>time stop</option><option>salida de emergencia</option><option>sistema detenido</option></select></div>
      <div class="field"><label>Período</label><select id="f-d"><option value="1">Hoy (24 h)</option><option value="7">7 días</option><option value="30" selected>30 días</option><option value="3650">Todo</option></select></div>
    </div>
    <label style="display:flex;gap:8px;align-items:center;font-size:13px"><input type="checkbox" id="f-e" style="width:auto"> Incluir ciclos de capital anteriores (antes de reiniciar)</label>
  </div>
  <div class="grid g4" style="margin-bottom:14px" id="sum"></div>
  <div class="card"><div class="table-wrap"><table>
    <thead><tr><th>Cierre</th><th>Token</th><th>Capital</th><th>Entrada → Salida</th><th>Fees + slip.</th><th>PnL</th><th>Salida</th></tr></thead>
    <tbody id="rows"></tbody></table></div></div>`;

  let data = [];
  async function load() {
    const days = Number($("#f-d").value);
    let q = sb.from("trades").select("*").eq("user_id", user.id).gte("closed_at", new Date(Date.now() - days * 86400_000).toISOString()).order("closed_at", { ascending: false }).limit(500);
    if (!$("#f-e").checked) q = q.eq("epoch", pf.epoch);
    const { data: d, error } = await q;
    if (error) throw error;
    data = d ?? [];
    paint();
  }
  function paint() {
    const qs = $("#f-q").value.trim().toLowerCase(), r = $("#f-r").value, x = $("#f-x").value;
    const rows = data.filter((t) => (!qs || t.symbol.toLowerCase().includes(qs) || t.token_address.toLowerCase().includes(qs))
      && (!r || (r === "win" ? Number(t.pnl_usd) > 0 : Number(t.pnl_usd) <= 0)) && (!x || String(t.exit_reason).startsWith(x)));
    const pnl = rows.reduce((a, t) => a + Number(t.pnl_usd), 0), fees = rows.reduce((a, t) => a + Number(t.fees_usd) + Number(t.slippage_usd), 0);
    const wins = rows.filter((t) => Number(t.pnl_usd) > 0).length;
    $("#sum").innerHTML = `<div class="card kpi"><h3>Operaciones</h3><div class="v">${rows.length}</div></div>
      <div class="card kpi"><h3>PnL neto</h3><div class="v ${cls(pnl)}">${usd(pnl, true)}</div></div>
      <div class="card kpi"><h3>Win rate</h3><div class="v">${rows.length ? Math.round(wins / rows.length * 100) : 0}%</div><div class="s">${wins} ganadas / ${rows.length - wins} perdidas</div></div>
      <div class="card kpi"><h3>Costos (fees + slippage)</h3><div class="v warn">${usd(fees)}</div></div>`;
    $("#rows").innerHTML = rows.length ? rows.map((t, i) => `<tr class="click" data-i="${data.indexOf(t)}">
      <td class="mono">${dt(t.closed_at)}</td><td><b>${esc(t.symbol)}</b><div class="muted mono" style="font-size:11px">${short(t.token_address)}</div></td>
      <td class="mono">${usd(t.capital_used)}</td><td class="mono">${price(t.entry_price)} → ${price(t.exit_price)}</td>
      <td class="mono">${usd(Number(t.fees_usd) + Number(t.slippage_usd))}</td>
      <td class="mono ${cls(t.pnl_usd)}">${usd(t.pnl_usd, true)}<div style="font-size:11px">${pct(t.pnl_pct)}</div></td>
      <td style="max-width:240px">${esc(String(t.exit_reason).split(":")[0])}</td></tr>`).join("") : `<tr><td colspan="7" class="empty">No hay operaciones con esos filtros.</td></tr>`;
    page.querySelectorAll("tr.click").forEach((tr) => tr.addEventListener("click", () => detail(data[Number(tr.dataset.i)])));
  }
  function detail(t) {
    const agents = t.agents || {};
    const ag = ["SCOUT", "SECURITY", "WHALE", "SNIPER", "RISK", "NEXUS", "EXIT"].filter((k) => agents[k]).map((k) => {
      const a = agents[k];
      const txt = a.txt ?? a.reason ?? (k === "RISK" ? `posición ${usd(a.notional)}` : k === "NEXUS" ? `score combinado ${a.combined}` : JSON.stringify(a));
      return `<div class="ev"><span class="tag">${k}</span><div>${a.score !== undefined ? `<div class="meta">score ${a.score}</div>` : ""}${esc(txt)}</div></div>`;
    }).join("");
    modal(`<h3>${esc(t.symbol)} · ${esc(t.name ?? "")}</h3>
      <div class="muted mono" style="font-size:11px;word-break:break-all">${esc(t.token_address)}</div>
      <div class="grid g2" style="margin:14px 0">
        <div><label>Apertura</label><div class="mono">${dt(t.opened_at)}</div></div><div><label>Cierre</label><div class="mono">${dt(t.closed_at)}</div></div>
        <div><label>Capital usado</label><div class="mono">${usd(t.capital_used)}</div></div><div><label>Recibido al cerrar</label><div class="mono">${usd(t.proceeds_usd)}</div></div>
        <div><label>Precio entrada (mercado / efectivo)</label><div class="mono">${price(t.entry_price)} / ${price(t.effective_entry_price)}</div></div>
        <div><label>Precio salida (mercado / efectivo)</label><div class="mono">${price(t.exit_price)} / ${price(t.effective_exit_price)}</div></div>
        <div><label>Fees (DEX + red)</label><div class="mono">${usd(t.fees_usd)}</div></div><div><label>Slippage</label><div class="mono">${usd(t.slippage_usd)}</div></div>
        <div><label>PnL neto</label><div class="mono ${cls(t.pnl_usd)}">${usd(t.pnl_usd, true)} (${pct(t.pnl_pct)})</div></div>
      </div>
      <label>Motivo de entrada</label><p style="font-size:13px;line-height:1.5">${esc(t.entry_reason)}</p>
      <label>Motivo de salida</label><p style="font-size:13px">${esc(t.exit_reason)}</p>
      ${t.explanation ? `<label>Explicación de NEXUS ${t.ai_explained ? "(IA)" : ""}</label><p style="font-size:13px;line-height:1.5">${esc(t.explanation)}</p>` : ""}
      <label>Agentes participantes</label><div class="log" style="max-height:none">${ag || '<div class="empty">—</div>'}</div>
      <div style="text-align:right;margin-top:12px"><button class="btn" onclick="this.closest('.modal-bg').remove()">Cerrar</button></div>`);
  }
  ["#f-q", "#f-r", "#f-x"].forEach((s) => $(s).addEventListener("input", paint));
  ["#f-d", "#f-e"].forEach((s) => $(s).addEventListener("change", load));
  await load();
}
