export const PAYMENT_TOLERANCE = Number(process.env.PAYMENT_TOLERANCE ?? 0.1)

/**
 * @param {number} n
 */
export function round2(n) {
  return Math.round((Number(n) + Number.EPSILON) * 100) / 100
}

/**
 * @param {{ totalUsd: number|string|{toNumber?:()=>number}, payments?: Array<{ amountUsd: number|string|{toNumber?:()=>number} }> }} sale
 */
export function balanceUsdOf(sale) {
  const total = toNum(sale.totalUsd)
  const paid = (sale.payments ?? []).reduce((sum, p) => sum + toNum(p.amountUsd), 0)
  return round2(total - paid)
}

/**
 * @param {number} balanceUsd
 */
export function isSettled(balanceUsd) {
  return Math.abs(balanceUsd) <= PAYMENT_TOLERANCE
}

/**
 * Absorbe centavos de redondeo Bs↔USD: si el pago casi cubre el saldo,
 * acredita exactamente `balance` para que el libro quede en $0.
 * Overpay > tolerancia no se toca aquí (addPayment lo rechaza antes).
 *
 * @param {number} amountUsd
 * @param {number} balance
 */
export function settleCreditUsd(amountUsd, balance) {
  if (amountUsd > balance + PAYMENT_TOLERANCE) return amountUsd
  if (balance - amountUsd <= PAYMENT_TOLERANCE) return balance
  return amountUsd
}

/** Centavos de Bs: el restante de una promo se cobra en bolívares exactos. */
export const BS_BALANCE_TOLERANCE = 0.01

/**
 * Deuda en Bs fijos cuando TODAS las líneas tienen precio promo.
 * Una línea de catálogo deja el saldo en el camino USD × tasa.
 * Cargos cobrados al cliente se suman a la tasa recibida.
 *
 * @param {{ items?: Array<{ unitPriceBs?: *, quantity?: * }>, charges?: Array<{ billedToCustomer?: boolean, amountUsd?: * }>, payments?: Array<{ currency?: string, amount?: *, amountUsd?: *, rateUsed?: * }> }} sale
 * @param {number|null} [rate] BCV a 2 dp; hace falta si hay cargo en USD o un abono en USD
 * @returns {number|null}
 */
export function remainingFixedBs(sale, rate = null) {
  const items = sale.items ?? []
  if (items.length === 0) return null
  let debt = 0
  for (const it of items) {
    if (it?.unitPriceBs == null) return null
    const unit = toNum(it.unitPriceBs)
    const qty = Number(it.quantity)
    if (!(unit > 0) || !(qty > 0)) return null
    debt += unit * qty
  }
  debt = round2(debt)

  let billedUsd = 0
  for (const c of sale.charges ?? []) {
    if (c?.billedToCustomer) billedUsd += toNum(c.amountUsd)
  }
  billedUsd = round2(billedUsd)
  if (billedUsd > 0) {
    if (!(rate > 0)) return null
    debt = round2(debt + round2(billedUsd * rate))
  }

  let paid = 0
  for (const p of sale.payments ?? []) {
    if (p?.currency === 'BS') {
      paid += toNum(p.amount)
      continue
    }
    const payRate = p?.rateUsed != null ? toNum(p.rateUsed) : rate
    if (!(payRate > 0)) return null
    paid += toNum(p.amountUsd) * payRate
  }
  return round2(debt - paid)
}

/**
 * Punto único de saldos para lista, detalle, pago y receivables.
 * Lazy-import de rates para que los tests de dominio no toquen Redis.
 * @param {{ totalUsd: *, payments?: *[], items?: *[], charges?: *[] }} sale
 * @param {(source: string) => Promise<{ rate: number, fetchedAt: string }|null>} [readRateFn]
 * @returns {Promise<{ balanceUsd: number, balanceBs: number|null, bsRate: { rate: number, fetchedAt: string }|null, debtInBs: boolean }>}
 */
export async function balanceView(sale, readRateFn) {
  const balanceUsd = balanceUsdOf(sale)
  const readRate = readRateFn ?? (await import('../rates/store.js')).readRate
  const bsRate = await readRate('BCV')
  const rate = bsRate && bsRate.rate > 0 ? round2(bsRate.rate) : null
  const quote = rate != null ? { rate, fetchedAt: bsRate.fetchedAt } : null
  const fixedBs = remainingFixedBs(sale, rate)
  if (fixedBs != null) {
    return {
      balanceUsd,
      balanceBs: isSettled(balanceUsd) ? 0 : fixedBs,
      bsRate: quote,
      debtInBs: true,
    }
  }
  if (rate == null) {
    return { balanceUsd, balanceBs: null, bsRate: null, debtInBs: false }
  }
  return {
    balanceUsd,
    balanceBs: round2(balanceUsd * rate),
    bsRate: quote,
    debtInBs: false,
  }
}

function toNum(v) {
  if (v == null) return 0
  if (typeof v === 'number') return v
  if (typeof v === 'object' && typeof v.toNumber === 'function') return v.toNumber()
  return Number(v)
}
