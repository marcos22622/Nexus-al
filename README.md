# NEXUS AI — trading multiagente **simulado** en Solana

NEXUS AI es un sistema de *paper trading*: opera con **capital virtual** (US$ 50 por defecto) sobre **datos reales** de tokens de Solana
(DexScreener + RugCheck). No hay wallets, no se firman transacciones y no se mueve dinero real. Todo corre en planes gratis.

> ⚠️ Es una simulación educativa. No es asesoramiento financiero. Los resultados simulados no garantizan resultados reales.

---

## Cómo funciona

```
pg_cron (cada 2 min) ──► Edge Function engine-tick ──► DexScreener + RugCheck (APIs públicas)
                                 │
                 SCOUT · SECURITY · WHALE · SNIPER · EXIT · RISK   (código determinista)
                                 │
                       NEXUS (coordinador, pesos fijos)
                                 │   (Groq solo redacta la explicación, opcional)
                                 ▼
                     Postgres (Supabase) con RLS ──► Frontend estático (GitHub Pages / Netlify)
```

| Agente | Qué hace | Fuente |
|---|---|---|
| **SCOUT** | Descubre tokens nuevos/boosteados y filtra por liquidez, volumen 1 h y edad del par. | DexScreener `token-profiles`, `token-boosts`, `tokens/v1` |
| **SECURITY** | Mint/freeze authority, LP bloqueada/quemada, concentración top-10 (sin contar pools), riesgos graves, score. | RugCheck `/v1/tokens/{mint}/report` |
| **WHALE** | **Aproximación** de flujo grande: proporción compras/ventas, tamaño promedio de trade, aceleración de volumen, concentración de holders. Sin indexador on-chain pago no se ven wallets individuales: está rotulado como aproximación. | DexScreener + RugCheck |
| **SNIPER** | Señal de entrada: momentum 5 m / 1 h, ratio compras 5 m, actividad. No persigue velas de +15 % en 5 min. | DexScreener |
| **EXIT** | Stop loss, take profit, trailing stop, time stop, salida de emergencia si la liquidez cae >70 %, cierre al detener. Usa el precio real del mismo pool. | DexScreener `latest/dex/pairs` |
| **RISK** | Reglas duras en código. Cualquier bloqueo = no se opera. | Configuración del usuario |
| **NEXUS** | Score combinado `0.15·SCOUT + 0.30·SECURITY + 0.15·WHALE + 0.40·SNIPER`, umbral configurable. La IA **nunca** pisa a RISK. | — |

**Reglas de riesgo (configurables por usuario, validadas también por la base de datos):**
capital inicial US$ 50 · riesgo máx. 1 % del equity por operación (tamaño = riesgo ÷ distancia al stop, incluyendo fees y slippage, con tope por liquidez) ·
pérdida diaria máx. 3 % (frena entradas hasta el día siguiente) · máx. 3 posiciones · **sin apalancamiento** (el cash nunca puede ser negativo) ·
reinversión de ganancias opcional · bloqueo si falta información (“sin datos”) · enfriamiento de 60 min por token.

**Realismo de la simulación:** fee del DEX por lado (0,25 %), fee de red + prioridad por transacción (US$ 0,02), slippage extra por latencia (0,3 %),
impacto de precio por pool x·y=k (reserva ≈ liquidez/2). Se rechaza el trade si el impacto supera el máximo o si los costos de ida y vuelta
superan la mitad del take profit. Cada trade guarda token, timestamps, capital, precios de mercado y efectivos, fees, slippage, PnL,
motivos de entrada y salida y los agentes que participaron.

> 💡 **Con US$ 50 y 1 % de riesgo, las posiciones son chiquitas (~US$ 5) y las fees fijas pesan mucho** (US$ 0,04 de red ida y vuelta ≈ 0,8 % de la posición).
> Es intencional: así se ve cómo los costos reales se comen la ventaja en cuentas chicas.

**Controles:** *Iniciar* (opera) · *Pausar* (no abre nuevas, EXIT sigue gestionando) · *Detener* (cierra todo a mercado simulado en el próximo ciclo).

**IA (Groq, opcional):** modelo `openai/gpt-oss-20b` (configurable). Solo se usa para explicar trades aprobados/cerrados, el chat y el informe diario
—**nunca en cada tick ni para decidir**—, con un tope propio de 800 llamadas/día (`GROQ_DAILY_LIMIT`). Si no hay key, no hay presupuesto o falla,
se usan textos generados por código. La IA puede **proponer** cambios de reglas; quedan pendientes hasta que los apruebes en Configuración.

---

## Estructura

```
nexus-ai/
├── frontend/                      SPA estática (vanilla JS, sin build)
│   ├── index.html · config.example.js · css/styles.css
│   └── js/ app.js · ui.js · neural.js (red neuronal) · chart.js (equity)
│       └── pages/ dashboard · history · chat · reports · settings · integrations · auth · setup
├── supabase/
│   ├── config.toml
│   ├── migrations/
│   │   ├── 20261210000001_schema.sql   tablas, triggers, RPCs del motor
│   │   ├── 20261210000002_rls.sql      Row Level Security + realtime
│   │   └── 20261210000003_cron.sql     pg_cron + pg_net (motor 2 min, informe diario, limpieza)
│   └── functions/
│       ├── _shared/engine/            motor puro TS: types, dexscreener, rugcheck, agents, sim, nexus
│       ├── _shared/                   http (CORS/auth), groq, supabase_store, stats, proposals
│       ├── engine-tick/ · nexus-chat/ · daily-report/ · reset-capital/ · integrations-status/
├── tests/                         tests del motor (en vivo), reglas, SQL y UI
├── scripts/write-config.sh        genera frontend/config.js desde variables de entorno
├── .github/workflows/             pages.yml (deploy) · keepalive.yml (opcional)
├── netlify.toml · .env.example
```

Tablas: `profiles`, `settings`, `portfolios`, `positions`, `trades`, `agent_events`, `equity_snapshots`, `daily_reports`, `chat_messages`,
`rule_proposals`, `integration_status`, `engine_runs` (+ `token_security_cache` y `ai_usage`, solo servidor).
Cada usuario ve solo sus filas (RLS). El usuario **no puede** escribir cash, posiciones ni trades: eso lo hace solo el servidor.

---

## Puesta en marcha paso a paso (todo gratis)

### 0. Requisitos
- Cuenta en [supabase.com](https://supabase.com) (plan Free).
- [Supabase CLI](https://supabase.com/docs/guides/cli) en tu Mac: `brew install supabase/tap/supabase`.
- Opcional: key de [Groq](https://console.groq.com/keys) (plan gratis).

### 1. Crear el proyecto Supabase
1. *New project* → elegí región cercana (ej. São Paulo) y una contraseña de base de datos.
2. En **Project Settings → API** anotá: **Project URL**, **anon public key** (y la *service_role* — esa **no** va en ningún archivo del frontend).
3. En **Authentication → Providers → Email** dejá habilitado Email. (Si querés probar rápido, podés desactivar “Confirm email”.)
4. En **Authentication → URL Configuration** poné como *Site URL* la URL donde vas a publicar el frontend.

### 2. Base de datos (esquema + RLS)
En **SQL Editor** pegá y ejecutá, en orden:
1. `supabase/migrations/20261210000001_schema.sql`
2. `supabase/migrations/20261210000002_rls.sql`

(O con la CLI: `supabase link --project-ref TU_REF` y `supabase db push` — pero el paso del cron conviene hacerlo a mano, ver paso 5.)

### 3. Secrets de las funciones
```bash
cd nexus-ai
supabase login                        # abre el navegador (o usa SUPABASE_ACCESS_TOKEN)
supabase link --project-ref TU_REF    # TU_REF = lo que va antes de .supabase.co
openssl rand -hex 32                  # copiá el resultado: es tu CRON_SECRET
supabase secrets set CRON_SECRET=EL_VALOR_GENERADO
supabase secrets set GROQ_API_KEY=gsk_...            # opcional
supabase secrets set GROQ_MODEL=openai/gpt-oss-20b   # opcional (es el default)
```
`SUPABASE_URL` y `SUPABASE_SERVICE_ROLE_KEY` ya existen dentro de las funciones: no se setean.

### 4. Desplegar las Edge Functions
```bash
supabase functions deploy engine-tick --no-verify-jwt
supabase functions deploy daily-report --no-verify-jwt
supabase functions deploy nexus-chat
supabase functions deploy reset-capital
supabase functions deploy integrations-status
```
`engine-tick` y `daily-report` los llama el cron con el header `x-cron-secret`; las demás validan la sesión del usuario.

Prueba manual del motor:
```bash
curl -X POST "https://TU_REF.supabase.co/functions/v1/engine-tick" -H "x-cron-secret: EL_VALOR_GENERADO"
```

### 5. Activar el cron 24/7
1. **Database → Extensions**: habilitá `pg_cron` y `pg_net` (la migración también lo intenta).
2. En **SQL Editor** guardá los dos secretos en Vault (reemplazá valores):
   ```sql
   select vault.create_secret('https://TU_REF.supabase.co', 'nexus_project_url');
   select vault.create_secret('EL_VALOR_GENERADO', 'nexus_cron_secret');
   ```
3. Ejecutá `supabase/migrations/20261210000003_cron.sql`. Crea:
   - `nexus-engine-tick` cada 2 min (≈ 21.600 invocaciones/mes, el plan gratis incluye 500.000),
   - `nexus-daily-report` 03:10 UTC (00:10 Argentina), informe del día anterior,
   - `nexus-prune` diario: borra `agent_events` de más de 7 días y otros datos viejos (para no pasar los 500 MB).
4. Verificá: `select jobname, schedule, active from cron.job;` y en la app, **Integraciones → Verificar ahora**.

### 6. Publicar el frontend (gratis)
Copiá `frontend/config.example.js` → `frontend/config.js` y completá **Project URL** y **anon key** (son públicas por diseño; la seguridad la da RLS).

- **GitHub Pages (recomendado):** subí el repo, en *Settings → Secrets and variables → Actions → Variables* creá `SUPABASE_URL` y `SUPABASE_ANON_KEY`,
  y en *Settings → Pages* elegí *Source: GitHub Actions*. El workflow `pages.yml` genera `config.js` y publica `frontend/`.
- **Netlify (alternativa):** *Add new site → Import from Git*, definí las variables `SUPABASE_URL` y `SUPABASE_ANON_KEY`; `netlify.toml` ya publica `frontend/`.
- **Local:** `cd frontend && python3 -m http.server 8080` → http://localhost:8080

Si falta la configuración, la app muestra una pantalla explicando qué falta. **No existe modo demo con datos inventados.**

### 7. Usar
Registrate → Dashboard → **Iniciar**. En ≤ 2 minutos aparecen las primeras decisiones en el log y los pulsos en la red neuronal.

### 8. (Opcional) Evitar que Supabase pause el proyecto
El plan gratis pausa proyectos tras ~7 días sin actividad. El cron ya genera tráfico, y además podés activar
`.github/workflows/keepalive.yml` (usa las mismas variables `SUPABASE_URL`/`SUPABASE_ANON_KEY`) que hace un ping diario.

---

## Límites de los planes gratis (y cómo se respetan)
| Servicio | Límite | Cómo lo cuida NEXUS |
|---|---|---|
| Supabase Edge Functions | 500K invocaciones/mes | Cron cada 2 min (~21,6K/mes). El chat y los informes son a pedido. |
| Supabase DB | 500 MB | Limpieza diaria: eventos > 7 días, snapshots > 120 días; snapshot de equity cada 10 min como máximo; ~12 eventos por ciclo. |
| Supabase pausa | 7 días de inactividad | Cron + workflow keep-alive opcional. |
| Groq (`openai/gpt-oss-20b`) | 30 req/min, 1.000 req/día, 8K tokens/min, 200K tokens/día | Nunca por tick; tope propio 800/día; textos cortos; fallback de código. |
| DexScreener | ~60 req/min (perfiles/boosts), ~300 req/min (pares) | ~4–5 requests por ciclo, compartidos entre todos los usuarios. |
| RugCheck | API pública | Solo tokens que pasan SCOUT+SNIPER (máx. 5 por ciclo) con caché de 20 min. |

---

## Tests
```bash
# Motor contra APIs reales (DexScreener + RugCheck) con store en memoria
deno run --allow-net tests/engine_live_test.ts
# Reglas duras (RISK/EXIT/sizing/simulación) con fixtures de test
deno test tests/risk_rules_test.ts
# Migraciones SQL + RLS + RPCs en Postgres embebido
npm i @electric-sql/pglite && node tests/sql_migrations_test.mjs
# Typecheck de las funciones
deno check supabase/functions/*/index.ts
# Smoke visual del frontend (Playwright; respuestas de Supabase interceptadas solo para el test)
python3 tests/ui_smoke_test.py
```
Las salidas de la última corrida están en `tests/output/`.

---

## Limitaciones conocidas
- **Es una simulación.** El fill usa el precio de DexScreener del momento del ciclo (cada 2 min), no un fill real; en memecoins el precio puede moverse mucho entre ciclos, y un stop puede ejecutarse peor que el nivel configurado (se registra al precio real observado).
- **WHALE es una aproximación**: DexScreener no separa volumen de compra y de venta ni da wallets; sin un indexador on-chain pago no se detectan ballenas individuales.
- El modelo de impacto supone un pool x·y=k con reserva ≈ liquidez/2; pools concentrados (CLMM) o bonding curves pueden diferir. Los pares sin dato de liquidez (p. ej. bonding curve de pump.fun) se descartan.
- Los datos de DexScreener tienen caché de unos segundos/minutos; RugCheck puede tardar o fallar (entonces se bloquea).
- Precisión del cron: pg_cron dispara cada 2 min; si una corrida tarda más de ~110 s, la siguiente se salta.
- El equity de posiciones abiertas se valúa a precio de mercado (sin descontar costos de salida); el PnL realizado sí es neto.
- `engine-tick` no fue probado contra un proyecto Supabase real en este entorno (no había claves): el motor, las reglas, el SQL/RLS y la UI sí se probaron por separado.
