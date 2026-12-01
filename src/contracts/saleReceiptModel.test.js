import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { COMPANY } from './layawayContractModel.js'
import { saleReceiptModel } from './saleReceiptModel.js'
import { renderSaleReceipt } from './saleReceipt.js'

const START = '2026-11-02T16:00:00.000Z'

const cash = {
  id: 'sale_cash',
  status: 'PAGADA',
  createdAt: START,
  totalUsd: 40,
  customer: { name: 'Ana Pérez', phone: '04141234567' },
  items: [{
    quantity: 2,
    unitPriceUsd: 20,
    subtotalUsd: 40,
    product: { name: 'Bombillo' },
    variant: null,
  }],
  payments: [
    { amountUsd: 20, amount: 20, currency: 'USD', method: 'ZELLE', paidAt: START },
    { amountUsd: 20, amount: 800, currency: 'BS', method: 'PAGO_MOVIL', paidAt: '2026-11-02T18:00:00.000Z' },
  ],
  layaway: null,
}

const layaway = {
  id: 'sale_lay',
  status: 'PENDIENTE',
  createdAt: START,
  totalUsd: 125,
  customer: { name: 'Ana Pérez', phone: '04141234567' },
  items: [{
    quantity: 1,
    unitPriceUsd: 125,
    subtotalUsd: 125,
    product: { name: 'Ventilador solar SACO' },
    variant: { name: 'X-16' },
  }],
  payments: [{ amountUsd: 49, amount: 49, currency: 'USD', method: 'EFECTIVO_USD', paidAt: START }],
  layaway: {
    number: 7,
    startAt: START,
    downPaymentUsd: 49,
    installments: 4,
    everyDays: 7,
    deadlineDays: 30,
    penaltyPct: 20,
  },
}

describe('saleReceiptModel', () => {
  it('contado: encabezado, ítems, pagos y saldo, sin cronograma', () => {
    const m = saleReceiptModel(cash, new Date(START))
    assert.equal(m.title, 'Comprobante de venta')
    assert.equal(m.company.name, COMPANY.name)
    assert.equal(m.company.rif, COMPANY.rif)
    assert.equal(m.code, null)
    assert.equal(m.date, '02/11/2026')
    assert.equal(m.customerName, 'Ana Pérez')
    assert.equal(m.customerPhone, '04141234567')
    assert.equal(m.schedule, null)
    assert.deepEqual(m.items[0], {
      product: 'Bombillo',
      qty: '2',
      unitPrice: 'USD 20,00',
      subtotal: 'USD 40,00',
    })
    assert.equal(m.total, 'USD 40,00')
    assert.deepEqual(m.payments, [
      { date: '02/11/2026', method: 'Zelle', amount: 'USD 20,00' },
      { date: '02/11/2026', method: 'Pago móvil', amount: 'Bs. 800,00 (USD 20,00)' },
    ])
    assert.equal(m.paid, 'USD 40,00')
    assert.equal(m.balance, 'USD 0,00')
    assert.equal(JSON.stringify(m).includes('cláusula'), false)
  })

  it('apartado: cronograma calculado y una línea que apunta al contrato', () => {
    const m = saleReceiptModel(layaway, new Date('2026-11-12T16:00:00.000Z'))
    assert.equal(m.code, '00007')
    assert.equal(m.items[0].product, 'Ventilador solar SACO, modelo: X-16')
    assert.equal(m.total, 'USD 125,00')
    assert.equal(m.paid, 'USD 49,00')
    assert.equal(m.balance, 'USD 76,00')
    assert.deepEqual(m.schedule.header, ['Cuota', 'Fecha', 'Monto', 'Pagado', 'Estado'])
    assert.deepEqual(m.schedule.rows.map((r) => [r[0], r[2], r[3], r[4]]), [
      ['Inicial', '49,00', '49,00', 'Pagada'],
      ['Cuota 1', '19,00', '0,00', 'Vencida'],
      ['Cuota 2', '19,00', '0,00', 'Pendiente'],
      ['Cuota 3', '19,00', '0,00', 'Pendiente'],
      ['Cuota 4', '19,00', '0,00', 'Pendiente'],
    ])
    assert.equal(m.schedule.rows[1][1], '09/11/2026')
    assert.equal(m.schedule.note, 'Este comprobante no sustituye el contrato de apartado N° 00007.')
    assert.equal(JSON.stringify(m.schedule).includes('SEXTA'), false)
  })
})

describe('renderSaleReceipt', () => {
  it('contado y apartado salen como PDF', async () => {
    const a = await renderSaleReceipt(cash, new Date(START))
    const b = await renderSaleReceipt(layaway, new Date('2026-11-12T16:00:00.000Z'))
    assert.equal(a.subarray(0, 5).toString(), '%PDF-')
    assert.equal(b.subarray(0, 5).toString(), '%PDF-')
    assert.ok(a.length > 500)
    assert.ok(b.length > a.length)
  })
})
