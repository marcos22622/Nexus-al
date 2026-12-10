// Dashboard: balance, equity, PnL, posiciones con PnL en vivo, red neuronal, agentes, log de decisiones y controles.
import { $, ago, cls, confirmDialog, dt, esc, pct, price, toast, usd } from "../ui.js";
import { AGENTS, NeuralNet } from "../neural.js";
import { drawEquity } from "../chart.js";

const DEX = "https://api.dexscreener.com/latest/dex/pairs/solana/";

export async function render(page, { sb, user }) {
  page.innerHTML = `
  <div class="topbar"><h1>Centro de mando</h1><span class="sim-badge">Simulación · dinero virtual</span></div>
  <div class="hero">
    <div class="card neural"><canvas id="net"></canvas><div class="legend">Pulsos = eventos reales de los agentes (verde aprobó · rojo rechazó/cerró · gris sin datos)</div></div>
    <div class="card controls">
      <h3>Sistema <span class="muted" id="engine-age" style="letter-spacing:0;text-transform:none"></span></h3>
      <div class="state" id="state"><span class="led"></span><span id="state-txt">—</span></div>
      <div class="btns">
        <button class="btn primary" id="b-run">Iniciar</button>
        <button class="btn warnb" id="b-pause">Pausar</button>
        <button class="btn danger" id="b-stop">Detener</button>
      </div>
      <p class="muted" style="font-size:12px;margin:0;line-height:1.5"><b>Pausar</b>: no abre posiciones nuevas, pero sigue gestionando las abiertas.<br><b>Detener</b>: cierra todo a mercado (simulado) en el próximo ciclo y no opera.</p>
      <div id="halt" class="warn" style="font-size:13px"></div>
      <div class="grid g2" style="margin-top:auto">
        <div><div class="muted" style="font-size:11px">RIESGO/TRADE</div><div class="mono" id="r1">—</div></div>
        <div><div class="muted" style="font-size:11px">PÉRDIDA DIARIA MÁX.</div><div class="mono" id="r2">—</div></div>
      </div>
    </div>
  </div>
  <div class="grid g4" style="margin-bottom:14px">
    <div class="card kpi"><h3>Balance disponible</h3><div class="v" id="k-cash">—</div><div class="s" id="k-cash-s"></div></div>
    <div class="card kpi"><h3>Equity</h3><div class="v" id="k-eq">—</div><div class="s" id="k-eq-s"></div></div>
    <div class="card kpi"><h3>PnL hoy / semana / mes</h3><div class="v" id="k-day">—</div><div class="s" id="k-wm"></div></div>
    <div class="card kpi"><h3>Ganadas / perdidas</h3><div class="v" id="k-wl">—</div><div class="s" id="k-wr"></div></div>
  </div>
  <div class="grid g3" style="margin-bottom:14px">
    <div class="card span2"><h3>Curva de equity <span class="muted" id="eq-range" style="letter-spacing:0;text-transform:none"></span></h3><div class="chart"><canvas id="eq"></canvas></div></div>
    <div class="card"><h3>Posiciones abiertas <span class="pill" id="pos-n">0</span></h3><div id="positions"></div></div>
  </div>
  <div class="card" style="margin-bottom:14px"><h3>Agentes</h3><div class="agents" id="agents"></div></div>
  <div class="card"><h3>Log de decisiones en tiempo real <span class="pill ok" id="live">● en vivo</span></h3><div class="log" id="log"></div></div>`;

  const net = new NeuralNet($("#net"));
  let settings = null, portfolio = null, positions = [], trades = [], snaps = [], events = [], live = {};
  const lastByAgent = {};

  async function loadAll() {
    const [s, p, pos, ev, run] = await Promise.all([
      sb.from("settings").select("*").eq("user_id", user.id).single(),
      sb.from("portfolios").select("*").eq("user_id", user.id).single(),
      sb.from("positions").select("*").eq("user_id", user.id).order("opened_at", { ascending: false }),
      sb.from("agent_events").select("*").eq("user_id", user.id).order("created_at", { ascending: false }).limit(80),
      sb.from("engine_runs").select("started_at,ok,error").order("started_at", { ascending: false }).limit(1).maybeSingle(),
    ]);
    if (s.error) throw s.error;
    if (p.error) throw p.error;
    settings = s.data; portfolio = p.data; positions = pos.data ?? []; events = ev.data ?? [];
    const epoch = portfolio.epoch;
    const since = new Date(Date.now() - 31 * 86400_000).toISOString();
    const [t, sn] = await Promise.all([
      sb.from("trades").select("pnl_usd,closed_at").eq("user_id", user.id).eq("epoch", epoch).order("closed_at", { ascending: false }).limit(1000),
      sb.from("equity_snapshots").select("ts,equity").eq("user_id", user.id).eq("epoch", epoch).gte("ts", since).order("ts").limit(5000),
    ]);
    trades = t.data ?? []; snaps = sn.data ?? [];
    $("#engine-age").textContent = run.data ? `motor: ${ago(run.data.started_at)}${run.data.ok === false ? " (error)" : ""}` : "motor: nunca corrió";
    // actividad base de la red según los últimos 10 minutos
    const counts = {};
    const cutoff = Date.now() - 10 * 60000;
    for (const e of events) if (new Date(e.created_at).getTime() > cutoff) counts[e.agent] = (counts[e.agent] || 0) + 1;
    net.setActivity(counts);
    for (const e of [...events].reverse()) lastByAgent[e.agent] = e;
    paint();
  }

  async function refreshLive() {
    if (!positions.length) return;
    const addrs = [...new Set(positions.map((p) => p.pair_address))].slice(0, 30);
    try {
      const r = await fetch(DEX + addrs.join(","));
      const j = await r.json();
      for (const pr of j.pairs ?? []) if (pr.priceUsd) live[pr.pairAddress] = { price: Number(pr.priceUsd), at: Date.now() };
      paint();
    } catch { /* si falla, se usa el último precio guardado por el motor */ }
  }

  function markPrice(p) { return live[p.pair_address]?.price ?? (p.last_price !== null ? Number(p.last_price) : null); }

  function periodPnl(equity, fromMs) {
    const first = snaps.find((s) => new Date(s.ts).getTime() >= fromMs);
    const base = first ? Number(first.equity) : Number(portfolio.initial_capital);
    return equity - base;
  }

  function paint() {
    if (!settings || !portfolio) return;
    const st = settings.system_state;
    $("#state").className = `state ${st}`;
    $("#state-txt").textContent = { running: "EN MARCHA — analizando cada 2 min", paused: "EN PAUSA — solo gestiona salidas", stopped: "DETENIDO" }[st] ?? st;
    $("#b-run").disabled = st === "running"; $("#b-pause").disabled = st !== "running"; $("#b-stop").disabled = st === "stopped";
    $("#r1").textContent = `${settings.risk_per_trade_pct}%`; $("#r2").textContent = `${settings.max_daily_loss_pct}%`;
    const todayKey = new Intl.DateTimeFormat("en-CA", { timeZone: settings.timezone }).format(new Date());
    $("#halt").textContent = portfolio.halted_day_key === todayKey ? `⛔ Entradas frenadas hoy: se alcanzó la pérdida diaria máxima (${settings.max_daily_loss_pct}%).` : "";

    let posValue = 0, unreal = 0;
    for (const p of positions) {
      const m = markPrice(p);
      const v = Number(p.qty) * (m ?? Number(p.entry_price));
      posValue += v; unreal += v - Number(p.capital_used);
    }
    const cash = Number(portfolio.cash_usd);
    const equity = cash + posValue;
    const init = Number(portfolio.initial_capital);
    $("#k-cash").textContent = usd(cash);
    $("#k-cash-s").textContent = `en posiciones: ${usd(posValue)}`;
    $("#k-eq").textContent = usd(equity);
    $("#k-eq-s").innerHTML = `<span class="${cls(equity - init)}">${pct((equity / init - 1) * 100)}</span> vs capital inicial ${usd(init)}`;
    const dayBase = portfolio.day_key === todayKey && portfolio.day_start_equity !== null ? Number(portfolio.day_start_equity) : null;
    const dayPnl = dayBase !== null ? equity - dayBase : periodPnl(equity, Date.now() - 86400_000);
    const now = new Date();
    const weekStart = Date.now() - 7 * 86400_000;
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
    $("#k-day").innerHTML = `<span class="${cls(dayPnl)}">${usd(dayPnl, true)}</span>`;
    $("#k-wm").innerHTML = `7d <span class="${cls(periodPnl(equity, weekStart))}">${usd(periodPnl(equity, weekStart), true)}</span> · mes <span class="${cls(periodPnl(equity, monthStart))}">${usd(periodPnl(equity, monthStart), true)}</span>`;
    const wins = trades.filter((t) => Number(t.pnl_usd) > 0).length, losses = trades.length - wins;
    $("#k-wl").innerHTML = `<span class="pos">${wins}</span> / <span class="neg">${losses}</span>`;
    $("#k-wr").textContent = trades.length ? `win rate ${(wins / trades.length * 100).toFixed(0)}% · PnL realizado ${usd(Number(portfolio.realized_pnl), true)}` : "sin operaciones cerradas todavía";

    // posiciones
    $("#pos-n").textContent = `${positions.length}/${settings.max_open_positions}`;
    $("#positions").innerHTML = positions.length ? positions.map((p) => {
      const m = markPrice(p);
      const val = m !== null ? Number(p.qty) * m : null;
      const pnl = val !== null ? val - Number(p.capital_used) : null;
      const isLive = Boolean(live[p.pair_address]);
      return `<div style="padding:10px 0;border-bottom:1px solid var(--line2)">
        <div style="display:flex;justify-content:space-between;gap:8px"><b>${esc(p.symbol)}</b><span class="mono ${cls(pnl)}">${pnl === null ? "sin datos" : `${usd(pnl, true)} (${pct(pnl / Number(p.capital_used) * 100)})`}</span></div>
        <div class="muted mono" style="font-size:11px;margin-top:3px">entrada ${price(p.entry_price)} · ${isLive ? "en vivo" : "último"} ${price(m)} · ${usd(p.capital_used)} · ${ago(p.opened_at)}</div>
        <div class="muted mono" style="font-size:11px">SL ${price(p.stop_price)} · TP ${price(p.take_profit_price)}</div></div>`;
    }).join("") : `<div class="empty">Sin posiciones abiertas.</div>`;

    // agentes
    $("#agents").innerHTML = AGENTS.map((a) => {
      const e = lastByAgent[a];
      const sc = e?.score;
      const scoreTxt = sc === null || sc === undefined ? "—" : a === "EXIT" ? pct(sc, 0) : a === "SCOUT" && e.verdict === "info" ? `${sc} ok` : Math.round(sc);
      const w = a === "EXIT" || a === "SCOUT" ? 50 : Math.max(0, Math.min(100, Number(sc) || 0));
      return `<div class="card agent"><div class="name">${a}<span class="tag ${e?.verdict ?? "info"}" style="font-size:9px">${esc(e?.verdict ?? "—")}</span></div>
        <div class="sc">${scoreTxt}</div><div class="txt">${esc(e?.explanation ?? "Sin actividad todavía.")}</div>
        <div class="bar"><i style="width:${w}%"></i></div><div class="muted" style="font-size:10px;margin-top:6px">${e ? ago(e.created_at) : ""}</div></div>`;
    }).join("");

    // log
    $("#log").innerHTML = events.length ? events.slice(0, 60).map(evHtml).join("") : `<div class="empty">Todavía no hay decisiones. Tocá <b>Iniciar</b>: el motor corre cada 2 minutos aunque cierres la app.</div>`;

    // equity
    const pts = snaps.map((s) => ({ t: new Date(s.ts).getTime(), v: Number(s.equity) }));
    if (pts.length) pts.push({ t: Date.now(), v: equity });
    drawEquity($("#eq"), pts, init);
    $("#eq-range").textContent = pts.length ? "últimos 30 días" : "";
  }

  function evHtml(e) {
    return `<div class="ev"><span class="tag ${e.verdict}">${e.agent}</span><div><div class="meta">${dt(e.created_at)}${e.symbol ? " · " + esc(e.symbol) : ""}${e.score !== null && e.score !== undefined ? " · score " + Math.round(e.score) : ""} · ${esc(e.verdict)}</div>${esc(e.explanation)}</div></div>`;
  }

  async function setState(next) {
    if (next === "stopped") {
      const ok = await confirmDialog("¿Detener NEXUS?", positions.length ? `Hay ${positions.length} posiciones abiertas: se cerrarán a precio de mercado (simulado) en el próximo ciclo.` : "No se abrirán posiciones nuevas.", "Detener", true);
      if (!ok) return;
    }
    const { error } = await sb.from("settings").update({ system_state: next }).eq("user_id", user.id);
    if (error) { toast(error.message, true); return; }
    settings.system_state = next; paint();
    toast({ running: "NEXUS en marcha. El primer ciclo corre en ≤ 2 min.", paused: "En pausa: solo gestiona salidas.", stopped: "Detenido." }[next]);
  }
  $("#b-run").addEventListener("click", () => setState("running"));
  $("#b-pause").addEventListener("click", () => setState("paused"));
  $("#b-stop").addEventListener("click", () => setState("stopped"));

  await loadAll();
  refreshLive();

  // Realtime (con polling de respaldo)
  const ch = sb.channel(`nexus-${user.id}`)
    .on("postgres_changes", { event: "INSERT", schema: "public", table: "agent_events", filter: `user_id=eq.${user.id}` }, (payload) => {
      const e = payload.new;
      events.unshift(e); events = events.slice(0, 80);
      lastByAgent[e.agent] = e;
      net.pulse(e.agent, e.verdict);
      paint();
    })
    .on("postgres_changes", { event: "*", schema: "public", table: "positions", filter: `user_id=eq.${user.id}` }, () => loadAll())
    .on("postgres_changes", { event: "UPDATE", schema: "public", table: "portfolios", filter: `user_id=eq.${user.id}` }, (p) => { portfolio = p.new; paint(); })
    .subscribe((status) => {
      const l = $("#live");
      if (l) { l.textContent = status === "SUBSCRIBED" ? "● en vivo" : "○ actualizando cada 20 s"; l.className = "pill " + (status === "SUBSCRIBED" ? "ok" : ""); }
    });
  const poll = setInterval(loadAll, 30000);
  const livePoll = setInterval(refreshLive, 20000);
  const onResize = () => paint();
  window.addEventListener("resize", onResize);
  return () => { clearInterval(poll); clearInterval(livePoll); sb.removeChannel(ch); net.destroy(); window.removeEventListener("resize", onResize); };
}
