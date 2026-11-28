import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { dayKey, layawaySchedule } from './layaway.js'
import { PAYMENT_TOLERANCE, round2 } from './balance.js'

// Mediodía en Caracas (UTC-4, sin horario de verano): el día calendario es el de la fecha.
const at = (day) => new Date(`${day}T16:00:00.000Z`)

const START = '2026-11-02'
const layaway = {
  startAt: at(START).toISOString(),
  downPaymentUsd: 49,
  installments: 4,
  everyDays: 7,
  deadlineDays: 30,
  penaltyPct: 20,
}
const TOTAL = 125
const AGREED = [49, 19, 19, 19, 19]

function pay(amountUsd, day, extra = {}) {
  return {
    amountUsd,
    amount: extra.amount ?? amountUsd,
    paidAt: at(day),
    currency: extra.currency ?? 'USD',
    method: 'EFECTIVO_USD',
    rateUsed: extra.rateUsed,
    note: extra.note ?? null,
  }
}

function schedule({ payments = [], now = START, totalUsd = TOTAL, terms = layaway } = {}) {
  return layawaySchedule({ totalUsd, layaway: terms, payments, now: at(now) })
}

function assertAgreed(s) {
  assert.deepEqual(s.rows.map((r) => r.expectedUsd), AGREED)
  assert.equal(round2(s.rows.reduce((sum, r) => sum + r.expectedUsd, 0)), s.totalUsd)
  assert.equal(s.rows.some((r) => r.status === 'SIN_PAGO'), false)
  assert.equal(s.rows.some((r) => Object.hasOwn(r, 'dueDay')), false)
}

describe('layawaySchedule', () => {
  it('paga a tiempo la inicial y la primera cuota sin mover lo pactado', () => {
    const s = schedule({
      now: '2026-11-09',
      payments: [pay(49, '2026-11-02'), pay(19, '2026-11-09')],
    })
    assertAgreed(s)
    assert.equal(s.rows[0].status, 'PAGADA')
    assert.equal(s.rows[0].overdue, false)
    assert.equal(s.rows[1].status, 'PAGADA')
    assert.equal(s.rows[1].paidUsd, 19)
    assert.equal(s.rows[2].status, 'PENDIENTE')
    assert.equal(s.rows[2].overdue, false)
    assert.deepEqual(s.next, { index: 2, label: 'Cuota 2', dueAt: s.rows[2].dueAt, amountUsd: 19 })
    assert.equal(s.overdue, false)
    assert.equal(s.penaltyUsd, 9.8)
    assert.equal(s.paidUsd, 68)
    assert.equal(s.remainingUsd, 57)
  })

  it('el día de la cuota sigue pendiente; al día siguiente queda VENCIDA con su monto', () => {
    const payments = [pay(49, '2026-11-02')]
    const onDue = schedule({ now: '2026-11-09', payments })
    assert.equal(onDue.rows[1].status, 'PENDIENTE')
    assert.equal(onDue.rows[1].overdue, false)
    assert.equal(onDue.next.index, 1)
    assert.equal(onDue.next.amountUsd, 19)

    // 23:59 en Caracas del día 9.
    const still = layawaySchedule({
      totalUsd: TOTAL,
      layaway,
      payments,
      now: new Date('2026-11-10T03:59:00.000Z'),
    })
    assert.equal(still.rows[1].status, 'PENDIENTE')
    assert.equal(dayKey(still.rows[1].dueAt), '2026-11-09')

    const late = layawaySchedule({
      totalUsd: TOTAL,
      layaway,
      payments,
      now: new Date('2026-11-10T04:00:00.000Z'),
    })
    assertAgreed(late)
    assert.equal(late.rows[1].status, 'VENCIDA')
    assert.equal(late.rows[1].overdue, true)
    assert.equal(late.rows[1].expectedUsd, 19)
    assert.equal(late.rows[1].paidUsd, 0)
    assert.equal(late.rows[2].expectedUsd, 19)
    assert.equal(late.rows[2].status, 'PENDIENTE')
    assert.equal(late.next.index, 1)
    assert.equal(late.next.label, 'Cuota 1')
    assert.equal(late.overdue, false)
  })

  it('un pago días después cae en la cuota vencida, no en la del día en que pagó', () => {
    // 20 nov, con la imputación vieja por paidAt, caía en la cuota 3 (vence el 23).
    const s = schedule({
      now: '2026-11-20',
      payments: [pay(49, '2026-11-02'), pay(19, '2026-11-20')],
    })
    assertAgreed(s)
    assert.equal(s.rows[1].status, 'PAGADA')
    assert.equal(s.rows[1].paidUsd, 19)
    assert.equal(s.rows[1].overdue, false)
    assert.equal(s.rows[1].payments[0].amountUsd, 19)
    assert.equal(s.rows[2].status, 'VENCIDA')
    assert.equal(s.rows[2].overdue, true)
    assert.equal(s.rows[2].paidUsd, 0)
    assert.equal(s.rows[2].expectedUsd, 19)
    assert.equal(s.rows[3].status, 'PENDIENTE')
    assert.equal(s.rows[3].paidUsd, 0)
    assert.equal(s.next.index, 2)
    assert.equal(s.next.amountUsd, 19)
  })

  it('un abono parcial vencido sigue PARCIAL y el faltante no se reparte', () => {
    const onTime = schedule({
      now: '2026-11-09',
      payments: [pay(49, '2026-11-02'), pay(10, '2026-11-09')],
    })
    assert.equal(onTime.rows[1].status, 'PARCIAL')
    assert.equal(onTime.rows[1].overdue, false)
    assert.equal(onTime.next.amountUsd, 9)

    const s = schedule({
      now: '2026-11-12',
      payments: [pay(49, '2026-11-02'), pay(10, '2026-11-12')],
    })
    assertAgreed(s)
    assert.equal(s.rows[1].status, 'PARCIAL')
    assert.equal(s.rows[1].overdue, true)
    assert.equal(s.rows[1].paidUsd, 10)
    assert.equal(s.rows[1].expectedUsd, 19)
    assert.equal(s.next.index, 1)
    assert.equal(s.next.amountUsd, 9)
    assert.equal(s.rows[2].paidUsd, 0)
    assert.equal(s.rows[2].expectedUsd, 19)
    assert.equal(s.rows[2].status, 'PENDIENTE')
  })

  it('el excedente de una cuota pasa a la siguiente y no cambia lo pactado', () => {
    const big = pay(30, '2026-11-09')
    const s = schedule({
      now: '2026-11-09',
      payments: [pay(49, '2026-11-02'), big],
    })
    assertAgreed(s)
    assert.equal(s.rows[1].paidUsd, 19)
    assert.equal(s.rows[1].status, 'PAGADA')
    assert.equal(s.rows[2].paidUsd, 11)
    assert.equal(s.rows[2].status, 'PARCIAL')
    assert.equal(s.rows[2].overdue, false)
    assert.equal(s.rows[2].expectedUsd, 19)
    assert.equal(big.amountUsd, 30)
    assert.equal(big.amount, 30)
    assert.equal(s.rows[1].payments[0].amountUsd, 19)
    assert.equal(s.rows[2].payments[0].amountUsd, 11)
    assert.equal(s.next.index, 2)
    assert.equal(s.next.amountUsd, 8)
  })

  it('un pago en Bs repartido no se duplica y no muta el original', () => {
    const p = pay(30, '2026-11-09', { amount: 3000, currency: 'BS', rateUsed: 100 })
    const s = schedule({ now: '2026-11-09', payments: [pay(49, '2026-11-02'), p] })
    assert.equal(s.rows[1].payments[0].amount, 1900)
    assert.equal(s.rows[1].payments[0].amountUsd, 19)
    assert.equal(s.rows[2].payments[0].amount, 1100)
    assert.equal(s.rows[2].payments[0].amountUsd, 11)
    assert.equal(s.rows[2].payments[0].rateUsed, 100)
    assert.equal(p.amount, 3000)
    assert.equal(p.amountUsd, 30)
  })

  it('todo pagado cierra el cronograma aunque ya pasó el plazo del contrato', () => {
    const s = schedule({
      now: '2026-12-10',
      payments: [pay(49, '2026-11-02'), pay(76, '2026-11-20')],
    })
    assertAgreed(s)
    assert.equal(s.paidUsd, 125)
    assert.equal(s.remainingUsd, 0)
    assert.equal(s.next, null)
    assert.equal(s.overdue, false)
    assert.equal(s.penaltyUsd, 9.8)
    assert.ok(s.rows.every((r) => r.status === 'PAGADA' && r.overdue === false))
  })

  it('tolerancia: centavos de menos saldan la cuota; centavos de más no abren la siguiente', () => {
    const short = schedule({
      now: '2026-11-09',
      payments: [pay(49, '2026-11-02'), pay(round2(19 - PAYMENT_TOLERANCE), '2026-11-09')],
    })
    assert.equal(short.rows[1].status, 'PAGADA')
    assert.equal(short.rows[1].paidUsd, round2(19 - PAYMENT_TOLERANCE))
    assert.equal(short.rows[2].paidUsd, 0)
    assert.equal(short.rows[2].status, 'PENDIENTE')
    assert.equal(short.next.index, 2)

    const over = schedule({
      now: '2026-11-09',
      payments: [pay(49, '2026-11-02'), pay(round2(19 + PAYMENT_TOLERANCE), '2026-11-09')],
    })
    assert.equal(over.rows[1].paidUsd, round2(19 + PAYMENT_TOLERANCE))
    assert.equal(over.rows[1].status, 'PAGADA')
    assert.equal(over.rows[2].paidUsd, 0)
    assert.equal(over.rows[2].status, 'PENDIENTE')

    const past = schedule({
      now: '2026-11-09',
      payments: [pay(49, '2026-11-02'), pay(round2(19 + PAYMENT_TOLERANCE + 0.01), '2026-11-09')],
    })
    assert.equal(past.rows[1].paidUsd, 19)
    assert.equal(past.rows[1].status, 'PAGADA')
    assert.equal(past.rows[2].paidUsd, round2(PAYMENT_TOLERANCE + 0.01))
    assert.equal(past.rows[2].status, 'PARCIAL')
    assert.equal(past.rows[1].expectedUsd, 19)
    assert.equal(past.rows[2].expectedUsd, 19)
  })

  it('faltar más que la tolerancia deja la cuota abierta', () => {
    const s = schedule({
      now: '2026-11-12',
      payments: [pay(49, '2026-11-02'), pay(round2(19 - PAYMENT_TOLERANCE - 0.01), '2026-11-12')],
    })
    assert.equal(s.rows[1].status, 'PARCIAL')
    assert.equal(s.rows[1].overdue, true)
    assert.equal(s.next.index, 1)
    assert.equal(s.rows[1].expectedUsd, 19)
  })

  it('saldar el total dentro de la tolerancia cierra next', () => {
    const s = schedule({
      now: '2026-11-20',
      payments: [pay(49, '2026-11-02'), pay(round2(76 - PAYMENT_TOLERANCE), '2026-11-20')],
    })
    assert.equal(s.remainingUsd, PAYMENT_TOLERANCE)
    assert.equal(s.next, null)
    assert.equal(s.overdue, false)
    assert.ok(s.rows.every((r) => r.status === 'PAGADA'))
    assert.deepEqual(s.rows.map((r) => r.expectedUsd), AGREED)
  })

  it('pagar de más no infla lo pactado y el contrato queda saldado', () => {
    const s = schedule({
      now: '2026-11-20',
      payments: [pay(49, '2026-11-02'), pay(80, '2026-11-20')],
    })
    assertAgreed(s)
    assert.equal(s.paidUsd, 129)
    assert.equal(s.remainingUsd, 0)
    assert.equal(s.next, null)
    assert.equal(s.rows[4].paidUsd, 23)
    assert.equal(s.rows[4].expectedUsd, 19)
    assert.equal(s.rows[4].status, 'PAGADA')
    assert.equal(s.overdue, false)
  })

  it('el plazo del contrato no se adelanta porque una cuota esté vencida', () => {
    const payments = [pay(49, '2026-11-02')]
    const onDeadline = schedule({ now: '2026-12-02', payments })
    assertAgreed(onDeadline)
    assert.equal(onDeadline.overdue, false)
    assert.equal(onDeadline.penaltyUsd, 9.8)
    assert.equal(dayKey(onDeadline.deadlineAt), '2026-12-02')
    assert.equal(onDeadline.rows[1].status, 'VENCIDA')
    assert.equal(onDeadline.rows[4].status, 'VENCIDA')
    assert.equal(onDeadline.next.index, 1)

    // 23:59 en Caracas del día 30 del plazo: todavía no vence el contrato.
    const still = layawaySchedule({
      totalUsd: TOTAL,
      layaway,
      payments,
      now: new Date('2026-12-03T03:59:00.000Z'),
    })
    assert.equal(still.overdue, false)
    assert.equal(still.penaltyUsd, 9.8)

    const after = layawaySchedule({
      totalUsd: TOTAL,
      layaway,
      payments,
      now: new Date('2026-12-03T04:00:00.000Z'),
    })
    assert.equal(after.overdue, true)
    assert.equal(after.penaltyUsd, 9.8)
    assert.equal(after.rows[1].expectedUsd, 19)
    assert.equal(after.next.index, 1)
  })

  it('next es la inicial si se venció sin pagar', () => {
    const s = schedule({ now: '2026-11-03', payments: [] })
    assert.equal(s.rows[0].status, 'VENCIDA')
    assert.equal(s.rows[0].overdue, true)
    assert.equal(s.rows[0].expectedUsd, 49)
    assert.equal(s.rows[0].paidUsd, 0)
    assert.equal(s.next.index, 0)
    assert.equal(s.next.label, 'Inicial')
    assert.equal(s.next.amountUsd, 49)
    assert.equal(s.rows[1].status, 'PENDIENTE')
  })

  it('la última cuota absorbe los centavos del reparto pactado', () => {
    const s = schedule({
      totalUsd: 100,
      terms: { ...layaway, downPaymentUsd: 30, installments: 3 },
      payments: [],
      now: START,
    })
    assert.deepEqual(s.rows.map((r) => r.expectedUsd), [30, 23.33, 23.33, 23.34])
    assert.equal(round2(s.rows.reduce((sum, r) => sum + r.expectedUsd, 0)), 100)
  })
})
