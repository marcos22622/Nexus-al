// Registro e inicio de sesión (Supabase Auth email + contraseña)
import { $, esc } from "../ui.js";

export function renderAuth(root, sb) {
  let mode = "login";
  const draw = () => {
    root.innerHTML = `<div class="center"><div class="card auth">
      <div class="brand"><span class="dot"></span>NEXUS AI</div>
      <div class="sub">Sistema multiagente de trading <b>simulado</b> en Solana.<br>Capital virtual · datos reales · sin wallets.</div>
      <div class="tabs"><button data-m="login" class="${mode === "login" ? "on" : ""}">Iniciar sesión</button><button data-m="signup" class="${mode === "signup" ? "on" : ""}">Registrarme</button></div>
      <form id="f">
        ${mode === "signup" ? `<div class="field"><label>Nombre</label><input name="name" autocomplete="name" placeholder="Cómo te llamamos"></div>` : ""}
        <div class="field"><label>Email</label><input name="email" type="email" required autocomplete="email" placeholder="vos@email.com"></div>
        <div class="field"><label>Contraseña</label><input name="pass" type="password" required minlength="8" autocomplete="${mode === "signup" ? "new-password" : "current-password"}" placeholder="Mínimo 8 caracteres"></div>
        <button class="btn primary" style="width:100%" type="submit">${mode === "signup" ? "Crear cuenta" : "Entrar"}</button>
        ${mode === "login" ? `<button class="btn sm" type="button" id="forgot" style="width:100%;margin-top:8px;border:0">¿Olvidaste la contraseña?</button>` : ""}
        <div class="msgline" id="msg"></div>
      </form>
      <p class="muted" style="font-size:11px;text-align:center;margin-top:14px">Simulación educativa. No es asesoramiento financiero. No se opera dinero real.</p>
    </div></div>`;
    root.querySelectorAll(".tabs button").forEach((b) => b.addEventListener("click", () => { mode = b.dataset.m; draw(); }));
    $("#forgot")?.addEventListener("click", async () => {
      const email = $("#f").email.value.trim();
      if (!email) { msg("Escribí tu email primero.", true); return; }
      const { error } = await sb.auth.resetPasswordForEmail(email, { redirectTo: location.origin + location.pathname });
      msg(error ? error.message : "Te mandamos un email para restablecer la contraseña.", Boolean(error));
    });
    $("#f").addEventListener("submit", async (e) => {
      e.preventDefault();
      const f = e.target;
      const btn = f.querySelector("button[type=submit]");
      btn.disabled = true;
      try {
        if (mode === "signup") {
          const { data, error } = await sb.auth.signUp({ email: f.email.value.trim(), password: f.pass.value, options: { data: { display_name: f.name.value.trim() } } });
          if (error) throw error;
          if (!data.session) msg("Cuenta creada. Revisá tu email para confirmarla y después iniciá sesión.");
        } else {
          const { error } = await sb.auth.signInWithPassword({ email: f.email.value.trim(), password: f.pass.value });
          if (error) throw error;
        }
      } catch (err) {
        const m = String(err.message || err);
        msg(/Invalid login/i.test(m) ? "Email o contraseña incorrectos." : /confirm/i.test(m) ? "Tenés que confirmar tu email antes de entrar." : m, true);
      } finally { btn.disabled = false; }
    });
  };
  const msg = (t, err = false) => { const m = $("#msg"); if (m) { m.innerHTML = esc(t); m.className = "msgline " + (err ? "neg" : "pos"); } };
  draw();
}
