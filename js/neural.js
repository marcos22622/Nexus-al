// Red neuronal animada: 6 agentes conectados al cerebro NEXUS. Los pulsos reflejan actividad REAL
// (eventos de agent_events): cada evento dispara un pulso desde el agente hacia NEXUS.
export const AGENTS = ["SCOUT", "SECURITY", "WHALE", "SNIPER", "EXIT", "RISK"];

export class NeuralNet {
  constructor(canvas) {
    this.c = canvas;
    this.ctx = canvas.getContext("2d");
    this.pulses = [];
    this.activity = Object.fromEntries(AGENTS.map((a) => [a, 0])); // 0..1
    this.nexusGlow = 0;
    this.verdictColor = {};
    this.t = 0;
    this.stars = Array.from({ length: 70 }, () => ({ x: Math.random(), y: Math.random(), r: Math.random() * 1.2 + 0.2, p: Math.random() * 6 }));
    this.resize = this.resize.bind(this);
    this.loop = this.loop.bind(this);
    window.addEventListener("resize", this.resize);
    this.resize();
    this.running = true;
    requestAnimationFrame(this.loop);
  }
  destroy() { this.running = false; window.removeEventListener("resize", this.resize); }
  resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const r = this.c.getBoundingClientRect();
    this.w = r.width; this.h = r.height;
    this.c.width = r.width * dpr; this.c.height = r.height * dpr;
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  nodes() {
    const cx = this.w / 2, cy = this.h / 2 + 8;
    const rx = Math.min(this.w * 0.38, 300), ry = Math.min(this.h * 0.32, 125);
    return AGENTS.map((a, i) => {
      const ang = -Math.PI / 2 + (i * 2 * Math.PI) / AGENTS.length;
      return { name: a, x: cx + Math.cos(ang) * rx, y: cy + Math.sin(ang) * ry };
    });
  }
  /** Llamar cuando llega un evento real de un agente. */
  pulse(agent, verdict) {
    const target = agent === "NEXUS" ? null : agent;
    if (agent === "NEXUS") { this.nexusGlow = 1; return; }
    if (!(target in this.activity)) return;
    this.activity[target] = Math.min(1, this.activity[target] + 0.35);
    const bad = ["reject", "fail", "close"].includes(verdict);
    this.pulses.push({ agent: target, t: 0, speed: 0.012 + Math.random() * 0.01, color: bad ? "255,77,109" : verdict === "no_data" ? "138,165,151" : "0,255,136" });
    if (this.pulses.length > 80) this.pulses.shift();
  }
  /** Nivel base según la actividad reciente (conteos de los últimos minutos). */
  setActivity(counts) {
    const max = Math.max(1, ...Object.values(counts));
    for (const a of AGENTS) this.activity[a] = Math.max(this.activity[a], (counts[a] || 0) / max * 0.6);
  }
  loop() {
    if (!this.running) return;
    const { ctx, w, h } = this;
    this.t += 0.016;
    ctx.clearRect(0, 0, w, h);
    // estrellas de fondo
    for (const s of this.stars) {
      ctx.fillStyle = `rgba(0,255,136,${0.08 + 0.08 * Math.sin(this.t + s.p)})`;
      ctx.beginPath(); ctx.arc(s.x * w, s.y * h, s.r, 0, 7); ctx.fill();
    }
    const cx = w / 2, cy = h / 2 + 8;
    const ns = this.nodes();
    // conexiones entre agentes vecinos
    ctx.lineWidth = 1;
    for (let i = 0; i < ns.length; i++) {
      const a = ns[i], b = ns[(i + 1) % ns.length];
      ctx.strokeStyle = "rgba(0,255,136,0.06)";
      ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
    }
    // conexiones al cerebro
    for (const n of ns) {
      const act = this.activity[n.name];
      const g = ctx.createLinearGradient(n.x, n.y, cx, cy);
      g.addColorStop(0, `rgba(0,255,136,${0.15 + act * 0.5})`);
      g.addColorStop(1, `rgba(0,255,136,${0.05 + act * 0.2})`);
      ctx.strokeStyle = g; ctx.lineWidth = 1 + act * 2;
      ctx.beginPath(); ctx.moveTo(n.x, n.y);
      ctx.quadraticCurveTo((n.x + cx) / 2 + (cy - n.y) * 0.08, (n.y + cy) / 2 + (n.x - cx) * 0.08, cx, cy);
      ctx.stroke();
    }
    // pulsos
    for (const p of this.pulses) {
      p.t += p.speed;
      const n = ns.find((x) => x.name === p.agent);
      if (!n) continue;
      const t = p.t;
      const qx = (n.x + cx) / 2 + (cy - n.y) * 0.08, qy = (n.y + cy) / 2 + (n.x - cx) * 0.08;
      const x = (1 - t) * (1 - t) * n.x + 2 * (1 - t) * t * qx + t * t * cx;
      const y = (1 - t) * (1 - t) * n.y + 2 * (1 - t) * t * qy + t * t * cy;
      ctx.fillStyle = `rgba(${p.color},0.95)`;
      ctx.shadowColor = `rgba(${p.color},1)`; ctx.shadowBlur = 14;
      ctx.beginPath(); ctx.arc(x, y, 3.2, 0, 7); ctx.fill();
      ctx.shadowBlur = 0;
      if (p.t >= 1) this.nexusGlow = Math.min(1, this.nexusGlow + 0.25);
    }
    this.pulses = this.pulses.filter((p) => p.t < 1);
    // nodos de agentes
    for (const n of ns) {
      const act = this.activity[n.name];
      const r = 16 + act * 5;
      const glow = ctx.createRadialGradient(n.x, n.y, 0, n.x, n.y, r * 2.6);
      glow.addColorStop(0, `rgba(0,255,136,${0.18 + act * 0.35})`); glow.addColorStop(1, "rgba(0,255,136,0)");
      ctx.fillStyle = glow; ctx.beginPath(); ctx.arc(n.x, n.y, r * 2.6, 0, 7); ctx.fill();
      ctx.fillStyle = "#020805"; ctx.strokeStyle = `rgba(0,255,136,${0.5 + act * 0.5})`; ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.arc(n.x, n.y, r, 0, 7); ctx.fill(); ctx.stroke();
      ctx.fillStyle = `rgba(0,255,136,${0.6 + act * 0.4})`;
      ctx.beginPath(); ctx.arc(n.x, n.y, 3 + act * 3, 0, 7); ctx.fill();
      ctx.fillStyle = "rgba(244,255,249,0.92)";
      ctx.font = "600 10px 'JetBrains Mono', monospace"; ctx.textAlign = "center";
      ctx.fillText(n.name, n.x, n.y + r + 15);
      this.activity[n.name] = Math.max(0, act - 0.0025);
    }
    // cerebro NEXUS
    const R = 30 + Math.sin(this.t * 2) * 2 + this.nexusGlow * 8;
    const bg = ctx.createRadialGradient(cx, cy, 0, cx, cy, R * 3);
    bg.addColorStop(0, `rgba(0,255,136,${0.35 + this.nexusGlow * 0.4})`); bg.addColorStop(1, "rgba(0,255,136,0)");
    ctx.fillStyle = bg; ctx.beginPath(); ctx.arc(cx, cy, R * 3, 0, 7); ctx.fill();
    ctx.strokeStyle = "rgba(0,255,136,0.9)"; ctx.lineWidth = 2; ctx.fillStyle = "#010603";
    ctx.beginPath(); ctx.arc(cx, cy, R, 0, 7); ctx.fill(); ctx.stroke();
    for (let k = 0; k < 3; k++) {
      ctx.strokeStyle = `rgba(0,255,136,${0.25 - k * 0.07})`; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.arc(cx, cy, R + 8 + k * 9, this.t * (k % 2 ? -1 : 1), this.t * (k % 2 ? -1 : 1) + 4.2); ctx.stroke();
    }
    ctx.fillStyle = "#f4fff9"; ctx.font = "800 12px Inter, sans-serif"; ctx.textAlign = "center";
    ctx.fillText("NEXUS", cx, cy + 4);
    this.nexusGlow = Math.max(0, this.nexusGlow - 0.01);
    requestAnimationFrame(this.loop);
  }
}
