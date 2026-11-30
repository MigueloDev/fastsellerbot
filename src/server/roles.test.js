import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  ownsSale,
  publicCashAccount,
  redactProductForSeller,
  redactSaleForSeller,
  sellerCanAccess,
} from './roles.js'

describe('sellerCanAccess', () => {
  it('allows catalog read, customers, own-sale flow, mobile bootstrap, and /me', () => {
    for (const route of [
      'GET /products',
      'GET /products/cuid',
      'GET /rates',
      'GET /rates/history',
      'GET /customers',
      'POST /customers',
      'GET /sales',
      'GET /sales/cuid',
      'POST /sales',
      'POST /sales/cuid/payments',
      'GET /payments/cuid/receipt-url',
      'POST /sales/cuid/deliver',
      'POST /sales/cuid/evidence',
      'GET /sales/cuid/evidence-url',
      'GET /sales/cuid/contract.pdf',
      'GET /sales/cuid/layaway-receipt.pdf',
      'POST /sales/cuid/contract-link',
      'GET /me',
      'GET /mobile/bootstrap',
      'GET /cash-accounts',
    ]) {
      const [method, pathname] = route.split(' ')
      assert.equal(sellerCanAccess(method, pathname), true, route)
    }
  })

  it('blocks admin-only routes', () => {
    for (const route of [
      'POST /products',
      'PATCH /products/cuid',
      'GET /products/cuid/stock',
      'PATCH /customers/cuid',
      'PATCH /sales/cuid',
      'POST /sales/cuid/void',
      'POST /sales/cuid/undeliver',
      'PUT /payments/cuid/receipt',
      'DELETE /payments/cuid/receipt',
      'GET /conversations',
      'GET /staff',
      'GET /receivables',
      'GET /metrics/summary',
      'POST /cash-accounts',
      'GET /cash-accounts/cuid',
      'PATCH /cash-accounts/cuid',
      'POST /cash-accounts/cuid/movements',
      'POST /cash-transfers',
      'GET /currency-purchases',
      'POST /currency-purchases',
      'GET /reports/sales',
      'GET /reports/fx',
      'GET /leads',
      'POST /leads',
      'DELETE /leads/cuid',
    ]) {
      const [method, pathname] = route.split(' ')
      assert.equal(sellerCanAccess(method, pathname), false, route)
    }
  })
})

describe('ownsSale', () => {
  it('matches only the seller, never a legacy sale', () => {
    assert.equal(ownsSale({ sellerId: 's1' }, 's1'), true)
    assert.equal(ownsSale({ sellerId: 's1' }, 's2'), false)
    assert.equal(ownsSale({ sellerId: null }, 's1'), false)
    assert.equal(ownsSale(null, 's1'), false)
  })
})

describe('redact', () => {
  it('drops cost and margin from a sale and purchase price from a product', () => {
    const sale = redactSaleForSeller({
      id: '1',
      costUsd: 2,
      profitUsd: 3,
      marginPct: 50,
      items: [{ id: 'i', unitCostUsd: 2, unitPriceUsd: 5 }],
    })
    assert.equal('costUsd' in sale, false)
    assert.equal('profitUsd' in sale, false)
    assert.equal('unitCostUsd' in sale.items[0], false)
    assert.equal(sale.items[0].unitPriceUsd, 5)

    const product = redactProductForSeller({ id: 'p', name: 'Teipe', purchasePriceUsd: 1 })
    assert.equal('purchasePriceUsd' in product, false)
    assert.equal(product.name, 'Teipe')
  })

  it('hides internal expenses but keeps charges billed to the customer', () => {
    const sale = redactSaleForSeller({
      id: '1',
      expensesUsd: 2,
      items: [],
      charges: [
        { id: 'c1', kind: 'DELIVERY', amountUsd: 3, billedToCustomer: true },
        { id: 'c2', kind: 'COMISION', amountUsd: 2, billedToCustomer: false },
      ],
    })
    assert.equal('expensesUsd' in sale, false)
    assert.deepEqual(sale.charges.map((c) => c.id), ['c1'])
  })

  it('drops balance from a cash account', () => {
    const account = publicCashAccount({
      id: 'a1',
      alias: 'Banesco',
      institution: 'Banesco',
      holder: 'Miguelo',
      currency: 'BS',
      balance: 123.45,
      active: true,
    })
    assert.deepEqual(account, {
      id: 'a1',
      alias: 'Banesco',
      institution: 'Banesco',
      currency: 'BS',
      active: true,
    })
  })
})
