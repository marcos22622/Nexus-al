// Cliente de la API pública de RugCheck (https://api.rugcheck.xyz). Sin key para /report.
// Si la API falla, devolvemos ok=false y el agente SECURITY reporta "sin datos" => RISK bloquea.
import type { IntegrationHealth, SecurityReport } from "./types.ts";

const BASE = "https://api.rugcheck.xyz/v1";

const num = (v: unknown): number | null => {
  if (v === null || v === undefined) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

// deno-lint-ignore no-explicit-any
export function normalizeReport(tokenAddress: string, d: any): SecurityReport {
  // deno-lint-ignore no-explicit-any
  const markets: any[] = Array.isArray(d?.markets) ? d.markets : [];
  // Cuentas que pertenecen a pools/mercados: no cuentan como "holders concentrados".
  const marketAccounts = new Set<string>();
  for (const m of markets) {
    for (const k of [m?.pubkey, m?.liquidityA, m?.liquidityB, m?.liquidityAAccount, m?.liquidityBAccount]) if (k) marketAccounts.add(String(k));
  }
  for (const k of Object.keys(d?.knownAccounts ?? {})) {
    const t = String(d.knownAccounts[k]?.type ?? "");
    if (t === "AMM" || t === "LOCKER") marketAccounts.add(k);
  }
  // deno-lint-ignore no-explicit-any
  const holders: any[] = (Array.isArray(d?.topHolders) ? d.topHolders : [])
    // deno-lint-ignore no-explicit-any
    .filter((h: any) => !marketAccounts.has(String(h?.owner)) && !marketAccounts.has(String(h?.address)));
  const pcts = holders.map((h) => num(h?.pct) ?? 0).sort((a, b) => b - a);
  const lpPcts = markets.map((m) => num(m?.lp?.lpLockedPct)).filter((x): x is number => x !== null);
  const lpTop = num(d?.lpLockedPct);
  // deno-lint-ignore no-explicit-any
  const risks: any[] = Array.isArray(d?.risks) ? d.risks : [];
  return {
    token_address: tokenAddress,
    ok: true,
    mint_authority: d?.mintAuthority ?? d?.token?.mintAuthority ?? null,
    freeze_authority: d?.freezeAuthority ?? d?.token?.freezeAuthority ?? null,
    rugged: Boolean(d?.rugged),
    score_normalised: num(d?.score_normalised),
    lp_locked_pct: lpPcts.length ? Math.max(...lpPcts) : lpTop,
    top10_holders_pct: d?.topHolders ? pcts.slice(0, 10).reduce((a, b) => a + b, 0) : null,
    top1_holder_pct: d?.topHolders ? (pcts[0] ?? 0) : null,
    total_holders: num(d?.totalHolders),
    danger_risks: risks.filter((r) => r?.level === "danger").map((r) => String(r?.name ?? "")),
    warn_risks: risks.filter((r) => r?.level === "warn").map((r) => String(r?.name ?? "")),
    fetched_at: new Date().toISOString(),
  };
}

export async function fetchSecurityReport(tokenAddress: string, timeoutMs = 12000): Promise<{ report: SecurityReport; health: IntegrationHealth }> {
  const t0 = Date.now();
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetch(`${BASE}/tokens/${tokenAddress}/report`, { signal: ctrl.signal, headers: { accept: "application/json" } });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const d = await r.json();
    return { report: normalizeReport(tokenAddress, d), health: { name: "rugcheck", ok: true, latency_ms: Date.now() - t0, error: null } };
  } catch (e) {
    const msg = (e as Error).name === "AbortError" ? "timeout" : (e as Error).message;
    return {
      report: {
        token_address: tokenAddress, ok: false, error: msg, mint_authority: null, freeze_authority: null, rugged: false,
        score_normalised: null, lp_locked_pct: null, top10_holders_pct: null, top1_holder_pct: null, total_holders: null,
        danger_risks: [], warn_risks: [], fetched_at: new Date().toISOString(),
      },
      health: { name: "rugcheck", ok: false, latency_ms: Date.now() - t0, error: msg },
    };
  } finally {
    clearTimeout(t);
  }
}
