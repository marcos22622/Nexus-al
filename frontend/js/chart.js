// Gráfico de equity hecho a mano en canvas (sin dependencias).
export function drawEquity(canvas, points, baseline) {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const r = canvas.getBoundingClientRect();
  canvas.width = r.width * dpr; canvas.height = r.height * dpr;
  const ctx = canvas.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const w = r.width, h = r.height;
  ctx.clearRect(0, 0, w, h);
  if (!points.length) {
    ctx.fillStyle = "#8aa597"; ctx.font = "13px Inter, sans-serif"; ctx.textAlign = "center";
    ctx.fillText("Todavía no hay historial de equity (el motor guarda un punto cada 10 min).", w / 2, h / 2);
    return;
  }
  const pad = { l: 54, r: 12, t: 12, b: 24 };
  const xs = points.map((p) => p.t), ys = points.map((p) => p.v);
  if (baseline) ys.push(baseline);
  let minY = Math.min(...ys), maxY = Math.max(...ys);
  if (maxY - minY < 0.01) { minY -= 0.5; maxY += 0.5; }
  const span = maxY - minY; minY -= span * 0.08; maxY += span * 0.08;
  const minX = Math.min(...xs), maxX = Math.max(...xs) || minX + 1;
  const X = (t) => pad.l + ((t - minX) / Math.max(1, maxX - minX)) * (w - pad.l - pad.r);
  const Y = (v) => pad.t + (1 - (v - minY) / (maxY - minY)) * (h - pad.t - pad.b);
  // grilla
  ctx.strokeStyle = "rgba(255,255,255,0.06)"; ctx.fillStyle = "#8aa597"; ctx.font = "10px 'JetBrains Mono', monospace"; ctx.textAlign = "right";
  for (let i = 0; i <= 4; i++) {
    const v = minY + ((maxY - minY) * i) / 4, y = Y(v);
    ctx.beginPath(); ctx.moveTo(pad.l, y); ctx.lineTo(w - pad.r, y); ctx.stroke();
    ctx.fillText(v.toFixed(2), pad.l - 6, y + 3);
  }
  ctx.textAlign = "center";
  const ticks = w < 480 ? 2 : 3;
  for (let i = 0; i <= ticks; i++) {
    const t = minX + ((maxX - minX) * i) / ticks;
    const d = new Date(t);
    const lbl = d.toLocaleDateString("es-AR", { day: "2-digit", month: "2-digit" }) + " " + d.toLocaleTimeString("es-AR", { hour: "2-digit", minute: "2-digit", hour12: false });
    ctx.textAlign = i === 0 ? "left" : i === ticks ? "right" : "center";
    ctx.fillText(lbl, i === 0 ? pad.l : i === ticks ? w - pad.r : X(t), h - 6);
  }
  if (baseline) {
    ctx.setLineDash([4, 4]); ctx.strokeStyle = "rgba(255,255,255,0.25)";
    ctx.beginPath(); ctx.moveTo(pad.l, Y(baseline)); ctx.lineTo(w - pad.r, Y(baseline)); ctx.stroke(); ctx.setLineDash([]);
  }
  const up = points[points.length - 1].v >= (baseline ?? points[0].v);
  const col = up ? "0,255,136" : "255,77,109";
  const grad = ctx.createLinearGradient(0, pad.t, 0, h - pad.b);
  grad.addColorStop(0, `rgba(${col},0.28)`); grad.addColorStop(1, `rgba(${col},0)`);
  ctx.beginPath();
  points.forEach((p, i) => (i ? ctx.lineTo(X(p.t), Y(p.v)) : ctx.moveTo(X(p.t), Y(p.v))));
  ctx.lineTo(X(points[points.length - 1].t), h - pad.b); ctx.lineTo(X(points[0].t), h - pad.b); ctx.closePath();
  ctx.fillStyle = grad; ctx.fill();
  ctx.beginPath();
  points.forEach((p, i) => (i ? ctx.lineTo(X(p.t), Y(p.v)) : ctx.moveTo(X(p.t), Y(p.v))));
  ctx.strokeStyle = `rgb(${col})`; ctx.lineWidth = 2; ctx.shadowColor = `rgb(${col})`; ctx.shadowBlur = 10; ctx.stroke(); ctx.shadowBlur = 0;
  const last = points[points.length - 1];
  ctx.fillStyle = `rgb(${col})`; ctx.beginPath(); ctx.arc(X(last.t), Y(last.v), 4, 0, 7); ctx.fill();
}
