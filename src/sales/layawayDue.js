import { round2 } from './balance.js'
import { dayKey, layawaySchedule, saleCodeOf } from './layaway.js'

const DAY_MS = 86_400_000

/** Default 7, entero, clamp 1..60. Vacío o no numérico → 7. */
export function clampWithinDays(value) {
  if (value == null || value === '') return 7
  const n = Number(value)
  if (!Number.isFinite(n)) return 7
  return Math.min(60, Math.max(1, Math.trunc(n)))
}

/** Días de calendario en Caracas entre hoy y el vencimiento. Negativo si ya pasó. */
function daysUntil(todayKey, dueAt) {
  const dueKey = dayKey(dueAt)
  const [ty, tm, td] = todayKey.split('-').map(Number)
  const [dy, dm, dd] = dueKey.split('-').map(Number)
  return Math.round((Date.UTC(dy, dm - 1, dd) - Date.UTC(ty, tm - 1, td)) / DAY_MS)
}

function rowDue(row, daysUntilDue, withinDays) {
  if (row.status === 'PAGADA') return false
  if (row.status === 'VENCIDA') return true
  if (row.status === 'PARCIAL' && row.overdue) return true
  return daysUntilDue >= 0 && daysUntilDue <= withinDays
}

/**
 * Cuotas de apartados abiertos (PENDIENTE) vencidas o por vencer en la ventana.
 * `sellerId` deja solo las ventas de ese vendedor; sin él, todas.
 * @param {object[]} sales
 * @param {{ withinDays?: unknown, now?: Date|string|number, sellerId?: string }} [opts]
 */
export function layawayDueItems(sales, { withinDays, now = new Date(), sellerId } = {}) {
  const days = clampWithinDays(withinDays)
  const today = dayKey(now)
  const items = []

  for (const sale of sales) {
    if (sale.status !== 'PENDIENTE' || !sale.layaway) continue
    if (sellerId && sale.sellerId !== sellerId) continue
    const schedule = layawaySchedule({
      totalUsd: sale.totalUsd,
      layaway: sale.layaway,
      payments: sale.payments ?? [],
      now,
    })
    schedule.rows.forEach((row, rowIndex) => {
      const daysUntilDue = daysUntil(today, row.dueAt)
      if (!rowDue(row, daysUntilDue, days)) return
      items.push({
        saleId: sale.id,
        saleCode: saleCodeOf(sale),
        customer: {
          id: sale.customer?.id ?? null,
          name: sale.customer?.name ?? '',
          phone: sale.customer?.phone ?? null,
        },
        seller: sale.seller ? { id: sale.seller.id, name: sale.seller.name ?? null } : null,
        rowIndex,
        label: row.label,
        dueAt: row.dueAt,
        expectedUsd: row.expectedUsd,
        paidUsd: row.paidUsd,
        balanceUsd: round2(row.expectedUsd - row.paidUsd),
        status: row.status,
        overdue: row.overdue,
        daysUntilDue,
      })
    })
  }

  items.sort((a, b) => {
    if (a.dueAt !== b.dueAt) return a.dueAt < b.dueAt ? -1 : 1
    if (a.saleId !== b.saleId) return a.saleId < b.saleId ? -1 : 1
    return a.rowIndex - b.rowIndex
  })
  return { withinDays: days, items }
}
