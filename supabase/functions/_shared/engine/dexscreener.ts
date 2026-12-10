// Cliente de la API pública de DexScreener (sin key). Límites públicos aproximados:
// 60 req/min para perfiles/boosts y 300 req/min para pares. Nunca inventamos precios:
// si un campo no viene en la respuesta queda en null y los agentes lo tratan como "sin datos".
import type { IntegrationHealth, MarketPair } from "./types.ts";

const BASE = "https://api.dexscreener.com";
const SOL = "solana";

async function getJson(url: string, timeoutMs = 10000): Promise<unknown> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetch(url, { signal: ctrl.signal, headers: { accept: "application/json" } });
    if (!r.ok) throw new Error(`HTTP ${r.status} en ${url.replace(BASE, "")}`);
    return await r.json();
  } finally {
    clearTimeout(t);
  }
}

const num = (v: unknown): number | null => {
  if (v === null || v === undefined || v === "") return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : null;
};

// deno-lint-ignore no-explicit-any
function txn(o: any): { buys: number; sells: number } | null {
  if (!o || typeof o !== "object") return null;
  const b = num(o.buys), s = num(o.sells);
  if (b === null || s === null) return null;
  return { buys: b, sells: s };
}

// deno-lint-ignore no-explicit-any
export function normalizePair(p: any, boosted = false): MarketPair | null {
  if (!p || p.chainId !== SOL || !p.baseToken?.address || !p.pairAddress) return null;
  return {
    token_address: p.baseToken.address,
    symbol: String(p.baseToken.symbol ?? "?").slice(0, 24),
    name: String(p.baseToken.name ?? "").slice(0, 64),
    pair_address: p.pairAddress,
    dex_id: String(p.dexId ?? ""),
    url: String(p.url ?? ""),
    price_usd: num(p.priceUsd),
    liquidity_usd: num(p.liquidity?.usd),
    fdv: num(p.fdv),
    pair_created_at: num(p.pairCreatedAt),
    volume: { m5: num(p.volume?.m5), h1: num(p.volume?.h1), h6: num(p.volume?.h6), h24: num(p.volume?.h24) },
    price_change: {
      m5: num(p.priceChange?.m5), h1: num(p.priceChange?.h1), h6: num(p.priceChange?.h6), h24: num(p.priceChange?.h24),
    },
    txns: { m5: txn(p.txns?.m5), h1: txn(p.txns?.h1), h24: txn(p.txns?.h24) },
    boosted,
    fetched_at: new Date().toISOString(),
  };
}

/** Direcciones de tokens Solana recientes: perfiles nuevos + boosts recientes + top boosts. */
export async function discoverTokenAddresses(limit = 30): Promise<{ addresses: string[]; boosted: Set<string>; health: IntegrationHealth }> {
  const t0 = Date.now();
  const boosted = new Set<string>();
  const ordered: string[] = [];
  const errors: string[] = [];
  const sources = [
    { url: `${BASE}/token-profiles/latest/v1`, boost: false },
    { url: `${BASE}/token-boosts/latest/v1`, boost: true },
    { url: `${BASE}/token-boosts/top/v1`, boost: true },
  ];
  const results = await Promise.allSettled(sources.map((s) => getJson(s.url)));
  results.forEach((res, i) => {
    if (res.status === "rejected") { errors.push(String(res.reason?.message ?? res.reason)); return; }
    const arr = Array.isArray(res.value) ? res.value : [];
    // deno-lint-ignore no-explicit-any
    for (const it of arr as any[]) {
      if (it?.chainId !== SOL || !it.tokenAddress) continue;
      if (sources[i].boost) boosted.add(it.tokenAddress);
      if (!ordered.includes(it.tokenAddress)) ordered.push(it.tokenAddress);
    }
  });
  const ok = errors.length < sources.length;
  return {
    addresses: ordered.slice(0, limit),
    boosted,
    health: { name: "dexscreener", ok, latency_ms: Date.now() - t0, error: errors.length ? errors.join(" | ") : null, details: { found: ordered.length } },
  };
}

/** Datos de pares para hasta 30 tokens por request; elige el par con más liquidez por token. */
export async function fetchBestPairs(addresses: string[], boosted = new Set<string>()): Promise<{ pairs: Map<string, MarketPair>; health: IntegrationHealth }> {
  const t0 = Date.now();
  const best = new Map<string, MarketPair>();
  const errors: string[] = [];
  for (let i = 0; i < addresses.length; i += 30) {
    const chunk = addresses.slice(i, i + 30);
    try {
      const arr = await getJson(`${BASE}/tokens/v1/${SOL}/${chunk.join(",")}`);
      // deno-lint-ignore no-explicit-any
      for (const raw of (Array.isArray(arr) ? arr : []) as any[]) {
        const p = normalizePair(raw, boosted.has(raw?.baseToken?.address));
        if (!p || !chunk.includes(p.token_address)) continue;
        const cur = best.get(p.token_address);
        if (!cur || (p.liquidity_usd ?? 0) > (cur.liquidity_usd ?? 0)) best.set(p.token_address, p);
      }
    } catch (e) {
      errors.push((e as Error).message);
    }
  }
  return {
    pairs: best,
    health: { name: "dexscreener", ok: errors.length === 0, latency_ms: Date.now() - t0, error: errors.join(" | ") || null, details: { pairs: best.size } },
  };
}

/** Precio actual por dirección de par (para posiciones abiertas: se valúa en el mismo pool). */
export async function fetchPairsByAddress(pairAddresses: string[]): Promise<{ pairs: Map<string, MarketPair>; health: IntegrationHealth }> {
  const t0 = Date.now();
  const out = new Map<string, MarketPair>();
  const errors: string[] = [];
  for (let i = 0; i < pairAddresses.length; i += 30) {
    const chunk = pairAddresses.slice(i, i + 30);
    try {
      // deno-lint-ignore no-explicit-any
      const res = await getJson(`${BASE}/latest/dex/pairs/${SOL}/${chunk.join(",")}`) as any;
      const list = Array.isArray(res?.pairs) ? res.pairs : res?.pair ? [res.pair] : [];
      for (const raw of list) {
        const p = normalizePair(raw);
        if (p) out.set(p.pair_address, p);
      }
    } catch (e) {
      errors.push((e as Error).message);
    }
  }
  return {
    pairs: out,
    health: { name: "dexscreener", ok: errors.length === 0, latency_ms: Date.now() - t0, error: errors.join(" | ") || null },
  };
}
