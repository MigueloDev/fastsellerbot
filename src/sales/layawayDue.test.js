import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { layawayDueItems } from './layawayDue.js'

const at = (day) => new Date(`${day}T16:00:00.000Z`)

function layawaySale(over = {}) {
  return {
    id: 's1',
    status: 'PENDIENTE',
    sellerId: 'seller-a',
    totalUsd: 125,
    customer: { id: 'c1', name: 'Ana Pérez', phone: '04141234567' },
    seller: { id: 'seller-a', name: 'Luis' },
    layaway: {
      number: 7,
      startAt: at('2026-11-02').toISOString(),
      downPaymentUsd: 49,
      installments: 4,
      everyDays: 7,
      deadlineDays: 30,
      penaltyPct: 20,
    },
    payments: [{ amountUsd: 49, paidAt: at('2026-11-02').toISOString() }],
    ...over,
  }
}

describe('layawayDueItems', () => {
  it('incluye vencidas y la ventana de hoy a hoy+withinDays, vencidas primero', () => {
    const { withinDays, items } = layawayDueItems([layawaySale()], {
      withinDays: 7,
      now: at('2026-11-12'),
    })
    assert.equal(withinDays, 7)
    assert.deepEqual(items.map((r) => r.label), ['Cuota 1', 'Cuota 2'])
    assert.equal(items[0].status, 'VENCIDA')
    assert.equal(items[0].overdue, true)
    assert.equal(items[0].daysUntilDue, -3)
    assert.equal(items[0].balanceUsd, 19)
    assert.equal(items[0].expectedUsd, 19)
    assert.equal(items[0].paidUsd, 0)
    assert.equal(items[0].rowIndex, 1)
    assert.equal(items[0].saleCode, '00007')
    assert.equal(items[0].dueAt, at('2026-11-09').toISOString())
    assert.deepEqual(items[0].customer, { id: 'c1', name: 'Ana Pérez', phone: '04141234567' })
    assert.deepEqual(items[0].seller, { id: 'seller-a', name: 'Luis' })
    assert.equal(items[1].status, 'PENDIENTE')
    assert.equal(items[1].overdue, false)
    assert.equal(items[1].daysUntilDue, 4)
    assert.ok(items[0].dueAt < items[1].dueAt)

    const tight = layawayDueItems([layawaySale()], { withinDays: 3, now: at('2026-11-12') })
    assert.deepEqual(tight.items.map((r) => r.label), ['Cuota 1'])

    const onDue = layawayDueItems([layawaySale()], { withinDays: 7, now: at('2026-11-09') })
    assert.deepEqual(onDue.items.map((r) => [r.label, r.daysUntilDue, r.status]), [
      ['Cuota 1', 0, 'PENDIENTE'],
      ['Cuota 2', 7, 'PENDIENTE'],
    ])
  })

  it('una parcial vencida entra aunque la fecha haya quedado atrás', () => {
    const { items } = layawayDueItems([
      layawaySale({
        payments: [
          { amountUsd: 49, paidAt: at('2026-11-02').toISOString() },
          { amountUsd: 10, paidAt: at('2026-11-10').toISOString() },
        ],
      }),
    ], { withinDays: 1, now: at('2026-11-12') })
    assert.equal(items.length, 1)
    assert.equal(items[0].label, 'Cuota 1')
    assert.equal(items[0].status, 'PARCIAL')
    assert.equal(items[0].overdue, true)
    assert.equal(items[0].paidUsd, 10)
    assert.equal(items[0].balanceUsd, 9)
    assert.equal(items[0].daysUntilDue, -3)
  })

  it('el vendedor solo ve sus ventas; pagadas, anuladas y contado no entran', () => {
    const own = layawaySale()
    const other = layawaySale({
      id: 's2',
      sellerId: 'seller-b',
      seller: { id: 'seller-b', name: 'María' },
      layaway: { ...own.layaway, number: 8 },
    })
    const paid = layawaySale({ id: 'paid', status: 'PAGADA' })
    const voided = layawaySale({ id: 'void', status: 'ANULADA' })
    const cash = layawaySale({ id: 'cash', layaway: null })
    const legacy = layawaySale({ id: 'legacy', sellerId: null, seller: null })

    const scoped = layawayDueItems([own, other, paid, voided, cash, legacy], {
      withinDays: 7,
      now: at('2026-11-12'),
      sellerId: 'seller-a',
    })
    assert.deepEqual([...new Set(scoped.items.map((r) => r.saleId))], ['s1'])

    const all = layawayDueItems([own, other, paid, voided, cash, legacy], {
      withinDays: 7,
      now: at('2026-11-12'),
    })
    assert.deepEqual([...new Set(all.items.map((r) => r.saleId))].sort(), ['legacy', 's1', 's2'])
    for (const id of ['paid', 'void', 'cash']) {
      assert.equal(all.items.find((r) => r.saleId === id), undefined)
    }
    assert.equal(all.items.find((r) => r.saleId === 'legacy').seller, null)
    assert.equal(all.items.find((r) => r.saleId === 's2').seller.name, 'María')
  })

  it('withinDays por defecto 7 y se recorta a 1..60', () => {
    assert.equal(layawayDueItems([], {}).withinDays, 7)
    assert.equal(layawayDueItems([], { withinDays: 0 }).withinDays, 1)
    assert.equal(layawayDueItems([], { withinDays: 60.9 }).withinDays, 60)
    assert.equal(layawayDueItems([], { withinDays: -4 }).withinDays, 1)
    assert.equal(layawayDueItems([], { withinDays: 'no' }).withinDays, 7)
  })
})
