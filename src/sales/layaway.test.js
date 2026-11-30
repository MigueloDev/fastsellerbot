import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { layawaySchedule, layawayTermsError } from './layaway.js'

// Contrato base: $125 = inicial 49 + 4 cuotas semanales de 19, plazo 30 días.
// 16:00 UTC = 12:00 Caracas, lejos del cambio de día.
const START = '2026-11-02T16:00:00Z'
const layaway = { startAt: START, downPaymentUsd: 49, installments: 4, everyDays: 7, deadlineDays: 30, penaltyPct: 20 }
const day = (n) => new Date(new Date(START).getTime() + n * 86_400_000).toISOString()
const expected = (s) => s.rows.map((r) => r.expectedUsd)
const sum = (xs) => Math.round(xs.reduce((a, b) => a + b, 0) * 100) / 100

describe('layawaySchedule', () => {
  it('sin pagos reproduce el contrato base', () => {
    const s = layawaySchedule({ totalUsd: 125, layaway, now: day(0) })
    assert.deepEqual(expected(s), [49, 19, 19, 19, 19])
    assert.deepEqual(s.rows.map((r) => r.label), ['Inicial', 'Cuota 1', 'Cuota 2', 'Cuota 3', 'Cuota 4'])
    assert.equal(s.penaltyUsd, 9.8)
    assert.equal(s.deadlineAt, day(30))
    assert.deepEqual(s.next, { index: 0, label: 'Inicial', dueAt: day(0), amountUsd: 49 })
  })

  it('inicial + abono mayor en la semana 1 baja las cuotas restantes', () => {
    const payments = [{ amountUsd: 49, paidAt: day(0) }, { amountUsd: 30, paidAt: day(5) }]
    const s = layawaySchedule({ totalUsd: 125, layaway, payments, now: day(8) })
    assert.deepEqual(expected(s), [49, 30, 15.33, 15.33, 15.34])
    assert.equal(sum(expected(s)), 125)
    assert.equal(s.remainingUsd, 46)
    assert.equal(s.next.label, 'Cuota 2')
  })

  it('abono menor sube las cuotas restantes', () => {
    const payments = [{ amountUsd: 49, paidAt: day(0) }, { amountUsd: 10, paidAt: day(6) }]
    const s = layawaySchedule({ totalUsd: 125, layaway, payments, now: day(8) })
    assert.deepEqual(expected(s), [49, 10, 22, 22, 22])
  })

  it('la cuota abierta con pago parcial mantiene su parte pendiente', () => {
    const payments = [{ amountUsd: 49, paidAt: day(0) }, { amountUsd: 5, paidAt: day(3) }]
    const s = layawaySchedule({ totalUsd: 125, layaway, payments, now: day(3) })
    assert.deepEqual(expected(s), [49, 19, 19, 19, 19])
    assert.equal(s.rows[1].status, 'PARCIAL')
    assert.equal(s.next.amountUsd, 14)
  })

  it('una semana sin pagar queda en 0 y su monto se corre', () => {
    const payments = [{ amountUsd: 49, paidAt: day(0) }]
    const s = layawaySchedule({ totalUsd: 125, layaway, payments, now: day(10) })
    assert.deepEqual(expected(s), [49, 0, 25.33, 25.33, 25.34])
    assert.equal(s.rows[1].status, 'SIN_PAGO')
  })

  it('pago después de la última cuota cae en la última; vencido tras el día 30', () => {
    const payments = [{ amountUsd: 49, paidAt: day(0) }, { amountUsd: 20, paidAt: day(29) }]
    const s = layawaySchedule({ totalUsd: 125, layaway, payments, now: day(31) })
    assert.equal(s.rows[4].paidUsd, 20)
    assert.equal(s.rows[4].expectedUsd, 76)
    assert.equal(sum(expected(s)), 125)
    assert.equal(s.overdue, true)
  })

  it('venta saldada: sin próxima cuota ni vencimiento', () => {
    const payments = [{ amountUsd: 125, paidAt: day(0) }]
    const s = layawaySchedule({ totalUsd: 125, layaway, payments, now: day(40) })
    assert.equal(s.remainingUsd, 0)
    assert.equal(s.next, null)
    assert.equal(s.overdue, false)
    assert.equal(sum(expected(s)), 125)
  })
})

describe('layawayTermsError', () => {
  const ok = { downPaymentUsd: 49, installments: 4, everyDays: 7, deadlineDays: 30, penaltyPct: 20 }
  it('acepta el contrato base', () => assert.equal(layawayTermsError(ok, 125), null))
  it('inicial ≥ total', () => assert.match(layawayTermsError({ ...ok, downPaymentUsd: 125 }, 125), /inicial/))
  it('plazo no cubre cuotas', () => assert.match(layawayTermsError({ ...ok, deadlineDays: 20 }, 125), /plazo/))
})
