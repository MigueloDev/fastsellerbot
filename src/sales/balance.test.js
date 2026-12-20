import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  round2,
  balanceUsdOf,
  balanceView,
  remainingFixedBs,
  isSettled,
  settleCreditUsd,
  PAYMENT_TOLERANCE,
} from './balance.js'

describe('balance', () => {
  it('round2 rounds to cents', () => {
    assert.equal(round2(13.695), 13.7)
    assert.equal(round2(13.694), 13.69)
  })

  it('BCV conversion uses rate rounded to 2 dp first', () => {
    // 1040 × 804.8109 (4 dp stored) must match 1040 × 804.81
    assert.equal(round2(1040 * round2(804.8109)), 837002.4)
  })

  it('balanceUsdOf = total − Σ payments', () => {
    const sale = {
      totalUsd: 20,
      payments: [{ amountUsd: 10 }, { amountUsd: '3.50' }],
    }
    assert.equal(balanceUsdOf(sale), 6.5)
  })

  it('exact USD payment settles', () => {
    const sale = { totalUsd: 20, payments: [{ amountUsd: 20 }] }
    assert.equal(balanceUsdOf(sale), 0)
    assert.equal(isSettled(0), true)
  })

  it('residual under tolerance settles; over does not', () => {
    assert.equal(isSettled(0.05), true)
    assert.equal(isSettled(PAYMENT_TOLERANCE), true)
    assert.equal(isSettled(PAYMENT_TOLERANCE + 0.01), false)
  })

  it('overpayment leaves negative balance beyond tolerance', () => {
    const bal = balanceUsdOf({ totalUsd: 20, payments: [{ amountUsd: 20.5 }] })
    assert.ok(bal < -PAYMENT_TOLERANCE)
    assert.equal(isSettled(bal), false)
  })

  it('Bs conversion residual example stays under tolerance when close', () => {
    // 20 USD − round2(500/36.52) = 20 − 13.69 = 6.31 remaining
    const amountUsd = round2(500 / 36.52)
    assert.equal(amountUsd, 13.69)
    const bal = balanceUsdOf({
      totalUsd: 20,
      payments: [{ amountUsd }, { amountUsd: 6.25 }],
    })
    assert.equal(bal, 0.06)
    assert.equal(isSettled(bal), true)
  })

  it('settleCreditUsd absorbe residuo de redondeo Bs→USD', () => {
    // $36 − round2(26741.18 / 744.23) = 36 − 35.93 = 0.07
    const raw = round2(26741.18 / 744.23)
    assert.equal(raw, 35.93)
    const credited = settleCreditUsd(raw, 36)
    assert.equal(credited, 36)
    assert.equal(balanceUsdOf({ totalUsd: 36, payments: [{ amountUsd: credited }] }), 0)
  })

  it('settleCreditUsd no toca abono parcial claro', () => {
    assert.equal(settleCreditUsd(20, 36), 20)
  })

  it('settleCreditUsd no absorbe overpay > tolerancia', () => {
    assert.equal(settleCreditUsd(36.2, 36), 36.2)
  })

  it('promo en Bs: el restante es el precio fijo, no USD × tasa', async () => {
    const sale = {
      totalUsd: 128.77,
      items: [{ unitPriceBs: 122000, quantity: 1 }],
      charges: [],
      payments: [],
    }
    assert.equal(remainingFixedBs(sale, 947.4), 122000)
    assert.equal(round2(128.77 * 947.4), 121996.7)
    const view = await balanceView(sale, async () => ({
      rate: 947.4,
      fetchedAt: '2026-12-20T00:00:00.000Z',
    }))
    assert.equal(view.debtInBs, true)
    assert.equal(view.balanceBs, 122000)
    assert.equal(view.balanceUsd, 128.77)
  })

  it('abono en Bs baja el restante fijo y una línea sin promo no', async () => {
    const partial = remainingFixedBs(
      {
        items: [{ unitPriceBs: 50000, quantity: 2 }],
        payments: [{ currency: 'BS', amount: 40000, amountUsd: 42.22 }],
      },
      947.4,
    )
    assert.equal(partial, 60000)
    assert.equal(
      remainingFixedBs({ items: [{ unitPriceBs: null, quantity: 1 }], payments: [] }, 947.4),
      null,
    )
  })
})
