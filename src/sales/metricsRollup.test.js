import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  previousWindow,
  summarizeProfit,
  sumTotalUsd,
  topProductLines,
} from './metricsRollup.js'

const line = (over = {}) => ({
  productId: 'p1',
  variantId: null,
  quantity: 2,
  unitCostUsd: 20,
  subtotalUsd: 80,
  ...over,
})

describe('summarizeProfit', () => {
  it('suma la ganancia y deja fuera la venta sin costo', () => {
    const result = summarizeProfit([
      {
        totalUsd: 100,
        items: [line()],
        charges: [{ amountUsd: 5, billedToCustomer: false }],
      },
      {
        totalUsd: 40,
        items: [line({ unitCostUsd: null, subtotalUsd: 40, quantity: 1 })],
        charges: [],
      },
    ])
    // 100 − 40 de costo − 5 de gasto
    assert.equal(result.totalUsd, 55)
    assert.equal(result.marginPct, 55)
    assert.equal(result.knownCount, 1)
    assert.equal(result.unknownCount, 1)
  })

  it('sin ventas conocidas no inventa cero', () => {
    const result = summarizeProfit([])
    assert.equal(result.totalUsd, null)
    assert.equal(result.marginPct, null)
    assert.equal(result.knownCount, 0)
  })
})

describe('topProductLines', () => {
  it('ordena por unidades y anula la ganancia si falta un costo', () => {
    const rows = topProductLines([
      {
        items: [
          line({ productId: 'caro', quantity: 1, subtotalUsd: 500, unitCostUsd: 100 }),
          line({ productId: 'mucho', quantity: 4, subtotalUsd: 40, unitCostUsd: 5 }),
        ],
      },
      {
        items: [line({ productId: 'mucho', quantity: 1, subtotalUsd: 10, unitCostUsd: null })],
      },
    ])
    assert.equal(rows[0].productId, 'mucho')
    assert.equal(rows[0].unitsSold, 5)
    assert.equal(rows[0].profitUsd, null)
    assert.equal(rows[1].productId, 'caro')
    assert.equal(rows[1].profitUsd, 400)
  })
})

describe('previousWindow', () => {
  it('retrocede el mismo largo', () => {
    const from = new Date('2026-11-01T04:00:00.000Z')
    const to = new Date('2026-11-09T16:00:00.000Z')
    const prev = previousWindow({ from, to })
    assert.equal(prev.to.toISOString(), '2026-11-01T03:59:59.999Z')
    assert.equal(prev.to.getTime() - prev.from.getTime(), to.getTime() - from.getTime())
  })

  it('todo el historial no tiene anterior', () => {
    assert.equal(previousWindow({}), null)
  })
})

describe('sumTotalUsd', () => {
  it('suma los totales', () => {
    assert.equal(sumTotalUsd([{ totalUsd: 10 }, { totalUsd: 2.5 }]), 12.5)
  })
})
