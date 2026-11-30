import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  toCsv,
  buildFxDetailCsv,
  buildFxSummaryCsv,
  fxCsvFilename,
} from './fxCsv.js'

const SALE_ID = 'sale_SECRET_id'
const PURCHASE_ID = 'purchase_SECRET_id'

function fakeReport() {
  return {
    period: {
      from: '2026-08-01T04:00:00.000Z',
      to: '2026-08-14T03:59:59.999Z',
    },
    totals: {
      count: 1,
      bsCollected: 1000.5,
      bsConverted: 800,
      bsPending: 200.5,
      usdtReceived: 12.5,
      usdCollected: 50,
      profitUsd: 10.25,
      purchasesCount: 1,
      purchasesBsSpent: 800,
      purchasesUsdt: 12.5,
    },
    sales: [
      {
        id: SALE_ID,
        createdAt: '2026-08-10T15:30:00.000Z',
        customer: { name: '=CMD()', cedula: 'V-1,234' },
        status: 'PAGADA',
        paymentState: 'PAGADA',
        totalUsd: 100,
        bsCollected: 1000.5,
        bsConverted: 800,
        bsPending: 200.5,
        usdtReceived: 12.5,
        usdCollected: 50,
        profitUsd: 10.25,
      },
    ],
    purchases: [
      {
        id: PURCHASE_ID,
        purchasedAt: '2026-08-11T18:00:00.000Z',
        binanceRate: 160.25,
        bsSpent: 800,
        expectedUsdt: 5,
        usdtReceived: 12.5,
        diffUsdt: 7.5,
        salesCount: 1,
        agentName: 'Ana',
        note: 'pago "urgente"',
      },
    ],
  }
}

describe('fxCsv', () => {
  it('escapes quotes, commas and formula injection', () => {
    const csv = toCsv(['A', 'B'], [['=CMD()', 'hola, "mundo"']])
    assert.equal(csv, "A,B\r\n'=CMD(),\"hola, \"\"mundo\"\"\"")
  })

  it('detail omits ids, has TOTAL rows and a Resumen block', () => {
    const csv = buildFxDetailCsv(fakeReport())
    assert.equal(csv.includes(SALE_ID), false)
    assert.equal(csv.includes(PURCHASE_ID), false)
    assert.match(csv, /^Fecha,Cliente,Cédula,Estado/)
    assert.match(csv, /TOTAL,1 venta,,/)
    assert.match(csv, /1000\.50,800\.00,200\.50,12\.5,50\.00,10\.25/)
    assert.match(csv, /Compras de divisas/)
    assert.match(csv, /TOTAL,1 compra,800\.00,,12\.5/)
    assert.match(csv, /Resumen\r\nConcepto,Valor/)
    assert.match(csv, /'=CMD\(\)/)
    assert.match(csv, /"pago ""urgente"""/)
  })

  it('summary is totals-only Concepto/Valor without row detail', () => {
    const csv = buildFxSummaryCsv(fakeReport())
    assert.equal(csv.includes(SALE_ID), false)
    assert.equal(csv.includes('Ana'), false)
    assert.match(csv, /^Concepto,Valor/)
    assert.match(csv, /Ventas,1/)
    assert.match(csv, /Bs cobrados,1000\.50/)
    assert.match(csv, /Compras,1/)
    assert.match(csv, /USDT comprados,12\.5/)
    assert.equal(csv.includes('PAGADA'), false)
  })

  it('filename encodes mode and range', () => {
    const from = new Date('2026-08-01T04:00:00.000Z')
    const to = new Date('2026-08-14T03:59:59.999Z')
    assert.equal(fxCsvFilename({}, 'detail'), 'divisas.csv')
    assert.equal(fxCsvFilename({}, 'summary'), 'divisas_resumen.csv')
    assert.equal(
      fxCsvFilename({ from, to }, 'detail'),
      'divisas_2026-08-01_a_2026-08-13.csv',
    )
  })
})
