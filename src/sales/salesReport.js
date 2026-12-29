import { round2 } from './balance.js'
import { availableQty, levelKey } from './availability.js'

function toNum(v) {
  if (v == null) return 0
  if (typeof v === 'number') return v
  if (typeof v === 'object' && typeof v.toNumber === 'function') return v.toNumber()
  return Number(v) || 0
}

/** CSV de ids; vacíos fuera. */
export function idsFromCsv(raw) {
  if (!raw) return []
  return [...new Set(String(raw).split(',').map((v) => v.trim()).filter(Boolean))]
}

/**
 * @param {{ productId: string, variantId?: string|null }} item
 * @param {string[]} productIds
 * @param {string[]} variantIds
 */
export function itemMatchesProduct(item, productIds, variantIds) {
  if (productIds.length > 0 && !productIds.includes(item.productId)) return false
  if (variantIds.length > 0 && !variantIds.includes(item.variantId ?? '')) return false
  return true
}

export function saleHasProduct(sale, productIds, variantIds) {
  if (productIds.length === 0 && variantIds.length === 0) return true
  return (sale.items ?? []).some((it) => itemMatchesProduct(it, productIds, variantIds))
}

/**
 * Unidades, facturación y ganancia de línea por producto/variante.
 * `remaining` es stock disponible actual (físico − comprometido), no del período.
 *
 * @param {Array<{ items: Array<{ productId: string, productName: string, variantId: string|null, variantName: string|null, quantity: number, subtotalUsd: number, unitCostUsd?: number|null }> }>} sales
 * @param {Map<string, number>} remainingByKey
 */
export function summarizeByProduct(sales, remainingByKey = new Map()) {
  const map = new Map()
  for (const sale of sales) {
    for (const it of sale.items) {
      const key = levelKey(it.productId, it.variantId)
      let row = map.get(key)
      if (!row) {
        row = {
          productId: it.productId,
          productName: it.productName,
          variantId: it.variantId,
          variantName: it.variantName,
          unitsSold: 0,
          revenueUsd: 0,
          costUsd: 0,
          missingCost: false,
          remainingQty: remainingByKey.get(key) ?? 0,
        }
        map.set(key, row)
      }
      row.unitsSold += it.quantity
      row.revenueUsd += it.subtotalUsd
      if (it.unitCostUsd == null) row.missingCost = true
      else row.costUsd += it.quantity * toNum(it.unitCostUsd)
    }
  }
  return [...map.values()]
    .sort((a, b) => b.revenueUsd - a.revenueUsd)
    .map((row) => ({
      productId: row.productId,
      productName: row.productName,
      variantId: row.variantId,
      variantName: row.variantName,
      unitsSold: row.unitsSold,
      revenueUsd: round2(row.revenueUsd),
      profitUsd: row.missingCost ? null : round2(row.revenueUsd - row.costUsd),
      remainingQty: row.remainingQty,
    }))
}

/**
 * @param {Array<{ productId: string, variantId: string|null, quantity: number }>} levels
 * @param {Map<string, number>} committed
 */
export function remainingByLevel(levels, committed) {
  const map = new Map()
  for (const level of levels) {
    const key = levelKey(level.productId, level.variantId)
    map.set(key, availableQty(level.quantity, committed.get(key) ?? 0))
  }
  return map
}

/**
 * @param {Array<{ profitUsd?: number|null }>} sales
 */
export function summarizeProfit(sales) {
  let sum = 0
  let knownCount = 0
  let unknownCount = 0
  for (const sale of sales) {
    if (sale.profitUsd == null) unknownCount += 1
    else {
      knownCount += 1
      sum += sale.profitUsd
    }
  }
  return {
    profitUsd: knownCount > 0 ? round2(sum) : null,
    knownCount,
    unknownCount,
  }
}
