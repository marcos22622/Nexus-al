"""Smoke test visual del frontend con Playwright (solo pruebas locales).

Las respuestas de Supabase se interceptan con FIXTURES de test para poder renderizar las pantallas
sin backend. Esto NO es un modo demo: la app real nunca muestra datos inventados.

Uso:  pip install playwright && playwright install chromium
      python tests/ui_smoke_test.py   (genera capturas en tests/screenshots/)
"""
import json, os, re, sys, threading, time, http.server, socketserver, base64
from datetime import datetime, timedelta, timezone
from playwright.sync_api import sync_playwright

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "frontend")
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "screenshots")
os.makedirs(OUT, exist_ok=True)
PORT = 0  # se asigna un puerto libre
UID = "11111111-1111-1111-1111-111111111111"
now = datetime.now(timezone.utc)
iso = lambda d: d.isoformat().replace("+00:00", "Z")


class H(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *a, **k):
        super().__init__(*a, directory=ROOT, **k)

    def log_message(self, *a):
        pass


httpd = socketserver.TCPServer(("127.0.0.1", 0), H)
PORT = httpd.server_address[1]
threading.Thread(target=httpd.serve_forever, daemon=True).start()
time.sleep(0.5)

# ---------- FIXTURES de test ----------
settings = {"user_id": UID, "system_state": "running", "timezone": "America/Argentina/Buenos_Aires", "initial_capital": 50, "risk_per_trade_pct": 1,
            "max_daily_loss_pct": 3, "max_open_positions": 3, "reinvest_profits": True, "stop_loss_pct": 8, "take_profit_pct": 20,
            "trailing_activation_pct": 10, "trailing_stop_pct": 6, "time_stop_minutes": 240, "dex_fee_pct": 0.25, "network_fee_usd": 0.02,
            "latency_slippage_pct": 0.3, "max_price_impact_pct": 1, "max_liquidity_share_pct": 0.5, "min_liquidity_usd": 20000,
            "min_volume_h1_usd": 10000, "min_pair_age_minutes": 15, "max_pair_age_hours": 72, "min_security_score": 70, "approve_threshold": 65, "min_position_usd": 1}
portfolio = {"user_id": UID, "cash_usd": 44.97, "initial_capital": 50, "realized_pnl": 0.41, "day_key": now.strftime("%Y-%m-%d"), "day_start_equity": 50.1, "halted_day_key": None, "epoch": 1}
positions = [{"id": "p1", "user_id": UID, "symbol": "FIXA", "name": "fixture", "token_address": "FixtureToken1111", "pair_address": "FixturePair1111", "opened_at": iso(now - timedelta(minutes=34)),
              "entry_price": 0.0000806, "effective_entry_price": 0.0000809, "qty": 61738, "capital_used": 5.03, "stop_price": 0.0000742, "take_profit_price": 0.0000967,
              "last_price": 0.0000851, "highest_price": 0.000087, "entry_reason": "fixture"}]
agents = ["SCOUT", "SECURITY", "WHALE", "SNIPER", "RISK", "NEXUS", "EXIT"]
events = [{"id": i, "user_id": UID, "agent": agents[i % 7], "symbol": "FIXA", "score": 60 + i, "verdict": ["info", "pass", "pass", "pass", "approve", "approve", "hold"][i % 7],
           "explanation": f"Evento de prueba {i} del agente {agents[i % 7]} (fixture de test).", "created_at": iso(now - timedelta(minutes=i))} for i in range(20)]
snaps = [{"ts": iso(now - timedelta(hours=48 - h)), "equity": 50 + (h % 7) * 0.08 - (h % 3) * 0.05} for h in range(48)]
trades = [{"id": f"t{i}", "user_id": UID, "epoch": 1, "symbol": f"FX{i}", "name": "fixture", "token_address": f"FixTok{i}", "opened_at": iso(now - timedelta(hours=i + 2)),
           "closed_at": iso(now - timedelta(hours=i + 1)), "capital_used": 5, "entry_price": 0.001, "exit_price": 0.0011 if i % 2 else 0.00092,
           "effective_entry_price": 0.00101, "effective_exit_price": 0.00109, "qty": 4900, "proceeds_usd": 5.3, "fees_usd": 0.06, "slippage_usd": 0.03,
           "pnl_usd": 0.3 if i % 2 else -0.45, "pnl_pct": 6 if i % 2 else -9, "entry_reason": "fixture", "exit_reason": "take profit: fixture" if i % 2 else "stop loss: fixture",
           "agents": {"SCOUT": {"score": 70, "txt": "fixture"}}, "explanation": "fixture"} for i in range(6)]
integrations = [{"name": n, "ok": n != "groq", "last_checked_at": iso(now), "last_ok_at": iso(now), "latency_ms": 120, "last_error": None if n != "groq" else "GROQ_API_KEY no configurada", "details": {}} for n in ["dexscreener", "rugcheck", "groq", "supabase", "cron"]]

TABLES = {"settings": settings, "portfolios": portfolio, "positions": positions, "agent_events": events, "equity_snapshots": snaps, "trades": trades,
          "engine_runs": {"started_at": iso(now - timedelta(seconds=70)), "ok": True}, "integration_status": integrations, "rule_proposals": [], "chat_messages": [], "daily_reports": []}


def handle(route):
    url = route.request.url
    m = re.search(r"/rest/v1/([a-z_]+)", url)
    if m:
        t = m.group(1)
        body = TABLES.get(t, [])
        accept = route.request.headers.get("accept", "")
        if "vnd.pgrst.object" in accept and isinstance(body, list):
            body = body[0] if body else None
        return route.fulfill(status=200, content_type="application/json", body=json.dumps(body))
    return route.fulfill(status=200, content_type="application/json", body="{}")


_cdn_cache = {}


def cdn(route):
    """El navegador de la sandbox no sale a internet directo: bajamos supabase-js con urllib y lo servimos."""
    import urllib.request
    url = route.request.url
    if url not in _cdn_cache:
        with urllib.request.urlopen(url, timeout=30) as r:
            _cdn_cache[url] = (r.read(), r.headers.get("content-type", "application/javascript"))
    body, ct = _cdn_cache[url]
    route.fulfill(status=200, body=body, content_type=ct)


def common_routes(p):
    p.route("https://cdn.jsdelivr.net/**", cdn)
    p.route("https://fonts.googleapis.com/**", lambda r: r.fulfill(status=200, content_type="text/css", body=""))


def fake_jwt():
    h = base64.urlsafe_b64encode(b'{"alg":"HS256","typ":"JWT"}').decode().rstrip("=")
    p = base64.urlsafe_b64encode(json.dumps({"sub": UID, "role": "authenticated", "exp": int(time.time()) + 3600}).encode()).decode().rstrip("=")
    return f"{h}.{p}.sig"


ok = True
with sync_playwright() as pw:
    b = pw.chromium.launch()
    # 1) Sin config => pantalla de setup (sin datos falsos)
    pg = b.new_page(viewport={"width": 1280, "height": 860})
    common_routes(pg)
    pg.route("**/config.js", lambda r: r.fulfill(status=404, body=""))
    pg.goto(f"http://127.0.0.1:{PORT}/", wait_until="domcontentloaded")
    pg.wait_for_selector("text=No hay modo demo")
    pg.screenshot(path=f"{OUT}/01_setup.png", full_page=True)

    cfg = 'window.NEXUS_CONFIG={SUPABASE_URL:"https://fixture.supabase.co",SUPABASE_ANON_KEY:"' + fake_jwt().replace("authenticated", "anon") + '"};'
    # 2) Con config, sin sesión => login
    ctx = b.new_context(viewport={"width": 1280, "height": 860})
    pg = ctx.new_page()
    common_routes(pg)
    pg.route("**/config.js", lambda r: r.fulfill(status=200, content_type="application/javascript", body=cfg))
    pg.route("https://fixture.supabase.co/**", handle)
    pg.goto(f"http://127.0.0.1:{PORT}/", wait_until="domcontentloaded")
    pg.wait_for_selector("text=Iniciar sesión", timeout=20000)
    pg.screenshot(path=f"{OUT}/02_login.png")

    # 3) Sesión de test => dashboard y demás páginas (desktop y móvil)
    session = {"access_token": fake_jwt(), "refresh_token": "x", "token_type": "bearer", "expires_in": 3600, "expires_at": int(time.time()) + 3600,
               "user": {"id": UID, "email": "test@nexus.local", "aud": "authenticated", "role": "authenticated"}}
    for name, vp in [("desktop", {"width": 1366, "height": 900}), ("iphone", {"width": 390, "height": 844})]:
        c = b.new_context(viewport=vp, device_scale_factor=2 if name == "iphone" else 1)
        c.add_init_script(f"localStorage.setItem('sb-fixture-auth-token', {json.dumps(json.dumps(session))});")
        p = c.new_page()
        errors = []
        common_routes(p)
        p.on("pageerror", lambda e: errors.append(str(e)))
        p.route("**/config.js", lambda r: r.fulfill(status=200, content_type="application/javascript", body=cfg))
        p.route("https://fixture.supabase.co/**", handle)
        p.route("https://api.dexscreener.com/**", lambda r: r.fulfill(status=200, content_type="application/json", body=json.dumps({"pairs": []})))
        for page_name in ["dashboard", "historial", "configuracion", "integraciones", "chat", "informes"]:
            p.goto(f"http://127.0.0.1:{PORT}/#/{page_name}", wait_until="domcontentloaded")
            p.wait_for_timeout(2500)
            p.screenshot(path=f"{OUT}/{name}_{page_name}.png", full_page=(page_name != "chat"))
            txt = p.inner_text("body")
            if "Error" in txt[:400] and page_name != "integraciones":
                print("ERROR en", name, page_name, txt[:300]); ok = False
        if errors:
            print(name, "errores JS:", errors); ok = False
        c.close()
    b.close()
print("UI smoke OK" if ok else "UI smoke con problemas")
sys.exit(0 if ok else 1)
