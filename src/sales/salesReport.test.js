import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  idsFromCsv,
  itemMatchesProduct,
  remainingByLevel,
  saleHasProduct,
  summarizeByProduct,
  summarizeProfit,
} from './salesReport.js'

describe('reporte de ventas', () => {
  it('filtra por producto y variante', () => {
    assert.deepEqual(idsFromCsv('a, b, a'), ['a', 'b'])
    const sale = {
      items: [
        { productId: 'p1', variantId: 'v1' },
        { productId: 'p2', variantId: null },
      ],
    }
    assert.equal(saleHasProduct(sale, ['p1'], []), true)
    assert.equal(saleHasProduct(sale, ['p1'], ['v2']), false)
    assert.equal(itemMatchesProduct(sale.items[1], ['p2'], []), true)
    assert.equal(saleHasProduct(sale, [], []), true)
  })

  it('suma restante disponible y anula ganancia si falta costo', () => {
    const remaining = remainingByLevel(
      [{ productId: 'p1', variantId: 'v1', quantity: 10 }],
      new Map([['p1|v1', 3]]),
    )
    assert.equal(remaining.get('p1|v1'), 7)

    const rows = summarizeByProduct(
      [
        {
          items: [
            {
              productId: 'p1',
              productName: 'Teipe',
              variantId: 'v1',
              variantName: 'Negro',
              quantity: 2,
              subtotalUsd: 20,
              unitCostUsd: 4,
            },
            {
              productId: 'p1',
              productName: 'Teipe',
              variantId: 'v1',
              variantName: 'Negro',
              quantity: 1,
              subtotalUsd: 10,
              unitCostUsd: null,
            },
          ],
        },
      ],
      remaining,
    )
    assert.equal(rows.length, 1)
    assert.equal(rows[0].unitsSold, 3)
    assert.equal(rows[0].revenueUsd, 30)
    assert.equal(rows[0].profitUsd, null)
    assert.equal(rows[0].remainingQty, 7)
  })

  it('suma ganancia solo de ventas con costo', () => {
    const r = summarizeProfit([{ profitUsd: 10 }, { profitUsd: null }, { profitUsd: 2.5 }])
    assert.deepEqual(r, { profitUsd: 12.5, knownCount: 2, unknownCount: 1 })
  })
})
