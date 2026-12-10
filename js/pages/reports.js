// Informes diarios (generados por el cron a las 00:10 ART o a pedido para hoy).
import { $, cls, esc, toast, usd } from "../ui.js";
import { callFn } from "../app.js";

export async function render(page, { sb, user }) {
  page.innerHTML = `<div class="topbar"><h1>Informes diarios</h1><button class="btn primary" id="gen">Generar informe de hoy</button></div><div id="list" class="grid"></div>`;
  async function load() {
    const { data, error } = await sb.from("daily_reports").select("*").eq("user_id", user.id).order("report_date", { ascending: false }).limit(60);
    if (error) throw error;
    $("#list").innerHTML = (data ?? []).length ? data.map((r) => {
      const s = r.stats || {};
      return `<div class="card"><h3>${esc(r.report_date)} <span class="pill ${r.ai_generated ? "ok" : ""}">${r.ai_generated ? "IA" : "código"}</span></h3>
        <div class="grid g4" style="margin-bottom:10px">
          <div><label>PnL realizado</label><div class="mono ${cls(s.pnl_usd)}">${usd(s.pnl_usd, true)}</div></div>
          <div><label>Operaciones</label><div class="mono">${s.trades ?? 0} (${s.wins ?? 0}G / ${s.losses ?? 0}P)</div></div>
          <div><label>Win rate</label><div class="mono">${Math.round(s.win_rate ?? 0)}%</div></div>
          <div><label>Fees + slippage</label><div class="mono warn">${usd((s.fees_usd ?? 0) + (s.slippage_usd ?? 0))}</div></div>
        </div>
        <p style="line-height:1.6;white-space:pre-wrap;margin:0">${esc(r.summary)}</p></div>`;
    }).join("") : `<div class="card empty">Todavía no hay informes. El cron genera uno por día; también podés generarlo ahora.</div>`;
  }
  $("#gen").addEventListener("click", async (e) => {
    e.target.disabled = true;
    try { await callFn("daily-report", {}); toast("Informe de hoy generado."); await load(); }
    catch (err) { toast(err.message, true); }
    finally { e.target.disabled = false; }
  });
  await load();
}
