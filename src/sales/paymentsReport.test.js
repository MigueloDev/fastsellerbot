import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mapPaymentPurchases, paymentsReportWhere } from './paymentsReport.js'

const from = new Date('2026-11-01T04:00:00.000Z')
const to = new Date('2026-11-30T03:59:59.999Z')

describe('reporte de pagos', () => {
  it('enlaza compras USDT a ventas no anuladas con un pago en Bs del período', () => {
    const where = paymentsReportWhere({ from, to, method: 'PAGO_MOVIL, NOPE, ZELLE' })
    const paid = {
      paidAt: { gte: from, lte: to },
      method: { in: ['PAGO_MOVIL', 'ZELLE'] },
    }
    assert.deepEqual(where.paymentWhere, paid)
    assert.deepEqual(where.activeSale, { status: { not: 'ANULADA' } })
    assert.deepEqual(where.allocationWhere, {
      sale: {
        status: { not: 'ANULADA' },
        payments: { some: { ...paid, currency: 'BS' } },
      },
    })
  })

  it('sin filtro no acota fecha ni método; el enlace sigue exigiendo Bs', () => {
    const where = paymentsReportWhere({ method: 'NO_EXISTE' })
    assert.deepEqual(where.paymentWhere, {})
    assert.deepEqual(where.allocationWhere.sale.payments, { some: { currency: 'BS' } })
  })

  it('convierte montos de la compra y deja la allocation por venta', () => {
    const rows = mapPaymentPurchases([{
      id: 'buy1',
      purchasedAt: to,
      binanceRate: { toNumber: () => 36.5 },
      bsSpent: '1000.50',
      usdtReceived: null,
      allocations: [
        { saleId: 's2', bsSpent: { toNumber: () => 400 }, usdtReceived: '10.5' },
      ],
    }])
    assert.deepEqual(rows, [{
      id: 'buy1',
      purchasedAt: to,
      binanceRate: 36.5,
      bsSpent: 1000.5,
      usdtReceived: 0,
      allocations: [{ saleId: 's2', bsSpent: 400, usdtReceived: 10.5 }],
    }])
  })
})
