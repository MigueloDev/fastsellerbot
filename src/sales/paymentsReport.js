import { PAYMENT_METHOD_KEYS } from './paymentMethods.js'

// Misma regla que `csvIn` en db/sales.js. Vive aquí para no importar Prisma.
function csvMethod(method) {
  if (!method) return undefined
  const values = method.split(',').map((v) => v.trim()).filter((v) => PAYMENT_METHOD_KEYS.includes(v))
  return values.length > 0 ? { in: values } : undefined
}

function toNum(v) {
  if (v == null) return 0
  if (typeof v === 'number') return v
  if (typeof v === 'object' && typeof v.toNumber === 'function') return v.toNumber()
  return Number(v)
}

/**
 * Filtros del reporte de pagos. El período es el del cobro (`paidAt`).
 * Las compras USDT entran por allocations de ventas no anuladas que tienen
 * un pago en Bs que cumple ese mismo filtro (la compra puede ser posterior).
 *
 * @param {{ from?: Date, to?: Date, method?: string }} filters
 */
export function paymentsReportWhere({ from, to, method } = {}) {
  const methodIn = csvMethod(method)
  /** @type {Record<string, any>} */
  const paymentWhere = {}
  if (from || to) {
    /** @type {{ gte?: Date, lte?: Date }} */
    const paidAt = {}
    if (from) paidAt.gte = from
    if (to) paidAt.lte = to
    paymentWhere.paidAt = paidAt
  }
  if (methodIn) paymentWhere.method = methodIn
  const activeSale = { status: { not: 'ANULADA' } }
  return {
    paymentWhere,
    activeSale,
    allocationWhere: {
      sale: { ...activeSale, payments: { some: { ...paymentWhere, currency: 'BS' } } },
    },
  }
}

/** @param {any[]} purchaseRows */
export function mapPaymentPurchases(purchaseRows) {
  return purchaseRows.map((purchase) => ({
    id: purchase.id,
    purchasedAt: purchase.purchasedAt,
    binanceRate: toNum(purchase.binanceRate),
    bsSpent: toNum(purchase.bsSpent),
    usdtReceived: toNum(purchase.usdtReceived),
    allocations: purchase.allocations.map((a) => ({
      saleId: a.saleId,
      bsSpent: toNum(a.bsSpent),
      usdtReceived: toNum(a.usdtReceived),
    })),
  }))
}
