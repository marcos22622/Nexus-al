// Modelo de ejecución simulada: fee del DEX por lado, fee de red en USD por transacción,
// impacto de precio por pool de producto constante (x*y=k) y slippage extra por latencia.
// Aproximación: la reserva del lado "quote" del pool ≈ liquidez USD / 2.
import type { Settings } from "./types.ts";

export interface Fill {
  ok: boolean;
  reason?: string;
  market_price: number;
  effective_price: number;
  qty: number;
  notional_usd: number; // valor de la orden antes de fees
  dex_fee_usd: number;
  network_fee_usd: number;
  slippage_usd: number; // pérdida por impacto + latencia vs precio de mercado
  impact_pct: number;
  cash_delta: number; // negativo en compras, positivo en ventas
}

const r2 = (x: number) => Math.round(x * 1e8) / 1e8;

export function quoteReserve(liquidityUsd: number): number {
  return Math.max(liquidityUsd / 2, 1);
}

/** Impacto aproximado (%) de una orden de `usd` contra un pool con `liquidityUsd`. */
export function priceImpactPct(usd: number, liquidityUsd: number): number {
  const R = quoteReserve(liquidityUsd);
  return (usd / (R + usd)) * 100;
}

export function simulateBuy(price: number, notionalUsd: number, liquidityUsd: number, s: Settings): Fill {
  const dexFee = notionalUsd * s.dex_fee_pct / 100;
  const amountIn = notionalUsd - dexFee;
  const R = quoteReserve(liquidityUsd);
  const impactFactor = 1 + amountIn / R; // precio promedio de ejecución en CPMM
  const latency = 1 + s.latency_slippage_pct / 100;
  const eff = price * impactFactor * latency;
  const qty = amountIn / eff;
  const slippage = amountIn - qty * price;
  const impactPct = (amountIn / R) * 100;
  return {
    ok: impactPct <= s.max_price_impact_pct,
    reason: impactPct > s.max_price_impact_pct ? `impacto ${impactPct.toFixed(2)}% > máximo ${s.max_price_impact_pct}%` : undefined,
    market_price: price, effective_price: eff, qty, notional_usd: r2(notionalUsd),
    dex_fee_usd: r2(dexFee), network_fee_usd: s.network_fee_usd, slippage_usd: r2(slippage), impact_pct: impactPct,
    cash_delta: -r2(notionalUsd + s.network_fee_usd),
  };
}

export function simulateSell(price: number, qty: number, liquidityUsd: number, s: Settings): Fill {
  const gross = qty * price;
  const R = quoteReserve(liquidityUsd);
  const out = (R * gross) / (R + gross) * (1 - s.latency_slippage_pct / 100);
  const dexFee = out * s.dex_fee_pct / 100;
  const proceeds = out - dexFee - s.network_fee_usd;
  return {
    ok: true, market_price: price, effective_price: qty > 0 ? out / qty : 0, qty, notional_usd: r2(gross),
    dex_fee_usd: r2(dexFee), network_fee_usd: s.network_fee_usd, slippage_usd: r2(gross - out),
    impact_pct: (gross / (R + gross)) * 100, cash_delta: r2(proceeds),
  };
}

export interface SizeResult {
  ok: boolean;
  notional: number;
  reason: string;
  details: Record<string, number>;
}

/**
 * Tamaño de posición desde la distancia al stop: arriesgar como máximo `risk_per_trade_pct` del capital
 * (incluyendo fees y slippage de ida y vuelta), con tope por cash disponible (sin apalancamiento),
 * por % del pool y por impacto máximo.
 */
export function sizePosition(equity: number, cash: number, _price: number, liquidityUsd: number, s: Settings): SizeResult {
  const base = s.reinvest_profits ? equity : Math.min(equity, s.initial_capital);
  const riskUsd = base * s.risk_per_trade_pct / 100;
  const fixedCosts = 2 * s.network_fee_usd;
  const d: Record<string, number> = { base_usd: base, risk_usd: riskUsd, fixed_costs_usd: fixedCosts };
  if (riskUsd <= fixedCosts) {
    return { ok: false, notional: 0, reason: `el riesgo permitido (US$${riskUsd.toFixed(3)}) no cubre las fees de red de ida y vuelta (US$${fixedCosts.toFixed(3)})`, details: d };
  }
  const variablePct = (s.stop_loss_pct + 2 * s.dex_fee_pct + 2 * s.latency_slippage_pct) / 100;
  let notional = (riskUsd - fixedCosts) / variablePct;
  // una iteración para incluir el impacto estimado de ida y vuelta
  const imp = priceImpactPct(notional, liquidityUsd) / 100;
  notional = (riskUsd - fixedCosts) / (variablePct + 2 * imp);
  d.notional_by_risk = notional;
  const capCash = Math.max(0, cash - s.network_fee_usd);
  const capPool = liquidityUsd * s.max_liquidity_share_pct / 100;
  d.cap_cash = capCash; d.cap_pool = capPool;
  notional = Math.min(notional, capCash, capPool);
  d.notional = notional;
  if (notional < s.min_position_usd) {
    return { ok: false, notional, reason: `posición resultante US$${notional.toFixed(2)} menor al mínimo US$${s.min_position_usd}`, details: d };
  }
  const impactPct = priceImpactPct(notional, liquidityUsd);
  d.impact_pct = impactPct;
  if (impactPct > s.max_price_impact_pct) {
    return { ok: false, notional, reason: `impacto estimado ${impactPct.toFixed(2)}% supera el máximo ${s.max_price_impact_pct}%`, details: d };
  }
  // Costos de ida y vuelta vs objetivo de ganancia: si las fees se comen más de la mitad del TP, no tiene sentido.
  const roundTripPct = (fixedCosts / notional) * 100 + 2 * s.dex_fee_pct + 2 * s.latency_slippage_pct + 2 * impactPct;
  d.round_trip_cost_pct = roundTripPct;
  if (roundTripPct > s.take_profit_pct / 2) {
    return { ok: false, notional, reason: `costos ida+vuelta ${roundTripPct.toFixed(2)}% superan la mitad del take profit (${s.take_profit_pct}%)`, details: d };
  }
  return { ok: true, notional: Math.round(notional * 100) / 100, reason: "tamaño OK", details: d };
}
