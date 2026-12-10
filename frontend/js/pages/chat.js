// Chat con NEXUS: responde con los datos reales del usuario (función nexus-chat).
import { $, esc } from "../ui.js";
import { callFn } from "../app.js";

const SUGGESTIONS = ["¿Por qué compraste lo último?", "¿Por qué cerraste la última operación?", "¿Cuánto gané o perdí hoy?", "¿Qué errores cometiste?", "¿Qué oportunidades estás analizando?", "¿Cuál es la mejor estrategia hasta ahora?"];

export async function render(page, { sb, user }) {
  page.innerHTML = `<div class="topbar"><h1>Chat con NEXUS</h1><span class="sim-badge">Responde con tus datos reales</span></div>
    <div class="card chat">
      <div class="msgs" id="msgs"></div>
      <div class="chips" id="chips">${SUGGESTIONS.map((s) => `<button>${esc(s)}</button>`).join("")}</div>
      <form class="composer" id="form"><input id="in" placeholder="Preguntale a NEXUS…" autocomplete="off" maxlength="1000"><button class="btn primary" type="submit">Enviar</button></form>
    </div>`;
  const box = $("#msgs");
  const add = (role, content, ai) => {
    const d = document.createElement("div");
    d.className = `msg ${role}`;
    d.innerHTML = esc(content) + (role === "assistant" && ai !== undefined ? `<span class="ai">${ai ? "redactado por IA (Groq) con tus datos" : "respuesta de código (sin IA)"}</span>` : "");
    box.appendChild(d);
    box.scrollTop = box.scrollHeight;
    return d;
  };
  const { data } = await sb.from("chat_messages").select("role,content,ai_generated,created_at").eq("user_id", user.id).order("created_at", { ascending: false }).limit(40);
  const hist = (data ?? []).reverse();
  if (!hist.length) add("assistant", "Hola, soy NEXUS. Coordino a SCOUT, SECURITY, WHALE, SNIPER, EXIT y RISK sobre tu capital virtual. Preguntame lo que quieras sobre tus operaciones.");
  hist.forEach((m) => add(m.role, m.content, m.role === "assistant" ? m.ai_generated : undefined));

  async function send(text) {
    if (!text.trim()) return;
    add("user", text);
    $("#in").value = "";
    const wait = add("assistant", "Analizando tus datos…");
    $("#form button").disabled = true;
    try {
      const r = await callFn("nexus-chat", { message: text });
      wait.remove();
      add("assistant", r.answer, r.ai_generated);
    } catch (e) {
      wait.remove();
      add("assistant", `No pude responder: ${e.message}`);
    } finally { $("#form button").disabled = false; }
  }
  $("#form").addEventListener("submit", (e) => { e.preventDefault(); send($("#in").value); });
  $("#chips").querySelectorAll("button").forEach((b) => b.addEventListener("click", () => send(b.textContent)));
}
