import { PAYMENT_TOLERANCE, round2 } from './balance.js'

const TZ = 'America/Caracas'
const DAY_MS = 86_400_000

/** 'YYYY-MM-DD' del día en Caracas (las fechas límite son por día, no por hora). */
export function dayKey(d) {
  return new Date(d).toLocaleDateString('en-CA', { timeZone: TZ })
}

function addDays(d, n) {
  return new Date(new Date(d).getTime() + n * DAY_MS)
}

function toNum(v) {
  if (v == null) return 0
  if (typeof v === 'object' && typeof v.toNumber === 'function') return v.toNumber()
  return Number(v)
}

/**
 * Porciones de un pago que cae en más de una cuota.
 * Si cabe en una sola, se devuelve el mismo objeto (sin copiar ni mutar).
 * Si se reparte, `amountUsd` es lo imputado a esa cuota y `amount` (Bs o USD
 * de origen) se prorratea; la última porción se queda el residuo de centavos.
 * @param {{ amountUsd: *, amount?: * }} p
 * @param {number[]} usds
 */
function paymentPortions(p, usds) {
  const fullUsd = round2(toNum(p.amountUsd))
  if (usds.length === 1 && round2(usds[0]) === fullUsd) return [p]
  const fullAmt = p.amount != null ? round2(toNum(p.amount)) : null
  let amtLeft = fullAmt
  return usds.map((usd, i) => {
    const copy = { ...p, amountUsd: usd }
    if (fullAmt != null && fullUsd > 0) {
      const last = i === usds.length - 1
      copy.amount = last ? amtLeft : round2((fullAmt * usd) / fullUsd)
      amtLeft = round2(amtLeft - copy.amount)
    }
    return copy
  })
}

/**
 * Cronograma de un apartado.
 *
 * Montos pactados, fijos: no dependen de la fecha ni de los pagos.
 * Invariante: Σ expectedUsd = totalUsd.
 * - Fila 0: `downPaymentUsd`.
 * - Cuotas 1..n-1: partes iguales del saldo (truncadas a centavos).
 * - Última cuota: el resto.
 * Una fila vencida conserva ese `expectedUsd`. El faltante no se corre
 * a las cuotas siguientes.
 *
 * Los pagos (ordenados por `paidAt`) se imputan en cascada a la primera
 * fila que todavía debe, sin mirar en qué fecha cayeron. Lo que sobra
 * sigue a la siguiente. El dinero que supera el total se queda en la última.
 *
 * Estado de cada fila (derivado al leer, no se persiste):
 * - PAGADA — saldo <= PAYMENT_TOLERANCE
 * - PARCIAL — hay abono y el saldo supera la tolerancia, aunque ya venció
 * - VENCIDA — el día de vencimiento (America/Caracas) ya pasó y no hay abono
 * - PENDIENTE — ese día no ha pasado y no hay abono
 * SIN_PAGO ya no se emite.
 *
 * `row.overdue` es true cuando el día de ESA fila ya pasó y no está PAGADA.
 * `schedule.overdue` es otra cosa: pasó `deadlineDays` desde la firma y el
 * total no está saldado. `penaltyUsd` sale de la inicial y no mira las cuotas.
 *
 * Fila pública: { label, dueAt, expectedUsd, paidUsd, status, overdue, payments }.
 * `payments[].amountUsd` es la porción imputada a esa fila.
 * `next` es la primera fila con saldo > tolerancia, vencida o no; null si
 * el total está saldado.
 *
 * @param {{
 *   totalUsd: *,
 *   layaway: { startAt: *, downPaymentUsd: *, installments: number, everyDays: number, deadlineDays: number, penaltyPct: * },
 *   payments?: Array<{ amountUsd: *, paidAt: *, amount?: * }>,
 *   now?: Date|string|number,
 * }} input
 */
export function layawaySchedule({ totalUsd, layaway, payments = [], now = new Date() }) {
  const total = round2(toNum(totalUsd))
  const down = round2(toNum(layaway.downPaymentUsd))
  const n = Math.max(1, Math.trunc(layaway.installments))
  const startAt = new Date(layaway.startAt)

  const rows = []
  let pool = total
  for (let i = 0; i <= n; i++) {
    const dueAt = addDays(startAt, i * layaway.everyDays)
    let expectedUsd
    if (i === n) {
      expectedUsd = round2(pool)
    } else {
      // Trunca a centavos: la última cuota absorbe el resto.
      const share = i === 0 ? down : Math.floor(Math.round(pool * 100) / (n - i + 1)) / 100
      expectedUsd = round2(Math.max(share, 0))
      pool = round2(pool - expectedUsd)
    }
    rows.push({
      label: i === 0 ? 'Inicial' : `Cuota ${i}`,
      dueAt: dueAt.toISOString(),
      dueDay: dayKey(dueAt),
      expectedUsd,
      paidUsd: 0,
      payments: [],
    })
  }

  const sorted = payments
    .map((p, i) => ({ p, i }))
    .sort((a, b) => new Date(a.p.paidAt) - new Date(b.p.paidAt) || a.i - b.i)
    .map(({ p }) => p)

  let cursor = 0
  for (const p of sorted) {
    let left = round2(toNum(p.amountUsd))
    if (!(left > 0)) continue
    const slices = []
    while (left > 0 && cursor < rows.length) {
      const row = rows[cursor]
      const room = round2(row.expectedUsd - row.paidUsd)
      // Ya está saldada (o le faltan solo centavos): no gastar el abono ahí.
      if (room <= PAYMENT_TOLERANCE) {
        cursor++
        continue
      }
      let applied = round2(Math.min(left, room))
      const spill = round2(left - applied)
      // ponytail: el excedente <= PAYMENT_TOLERANCE se queda en esta cuota
      // (no deja la siguiente en PARCIAL por centavos). Tope: PAYMENT_TOLERANCE
      // (default $0.10). Para imputar centavo a centavo, quitar este if.
      if (spill > 0 && spill <= PAYMENT_TOLERANCE) applied = left
      slices.push({ row, usd: applied })
      row.paidUsd = round2(row.paidUsd + applied)
      left = round2(left - applied)
      if (round2(row.expectedUsd - row.paidUsd) <= PAYMENT_TOLERANCE) cursor++
    }
    if (left > 0) {
      const last = rows[rows.length - 1]
      slices.push({ row: last, usd: left })
      last.paidUsd = round2(last.paidUsd + left)
      cursor = rows.length
    }
    const merged = []
    for (const s of slices) {
      const prev = merged[merged.length - 1]
      if (prev && prev.row === s.row) prev.usd = round2(prev.usd + s.usd)
      else merged.push({ row: s.row, usd: s.usd })
    }
    const parts = paymentPortions(p, merged.map((s) => s.usd))
    merged.forEach((s, i) => s.row.payments.push(parts[i]))
  }

  const paidUsd = round2(rows.reduce((s, r) => s + r.paidUsd, 0))
  const remainingUsd = round2(Math.max(0, total - paidUsd))
  const deadlineAt = addDays(startAt, layaway.deadlineDays)
  const today = dayKey(now)
  const settled = remainingUsd <= PAYMENT_TOLERANCE

  for (const r of rows) {
    const owed = round2(r.expectedUsd - r.paidUsd)
    const past = today > r.dueDay
    if (owed <= PAYMENT_TOLERANCE) {
      r.status = 'PAGADA'
      r.overdue = false
    } else if (r.paidUsd > 0) {
      r.status = 'PARCIAL'
      r.overdue = past
    } else if (past) {
      r.status = 'VENCIDA'
      r.overdue = true
    } else {
      r.status = 'PENDIENTE'
      r.overdue = false
    }
  }

  const nextIdx = settled ? -1 : rows.findIndex((r) => round2(r.expectedUsd - r.paidUsd) > PAYMENT_TOLERANCE)
  const next = nextIdx === -1 ? null : {
    index: nextIdx,
    label: rows[nextIdx].label,
    dueAt: rows[nextIdx].dueAt,
    amountUsd: round2(rows[nextIdx].expectedUsd - rows[nextIdx].paidUsd),
  }

  return {
    rows: rows.map(({ dueDay, ...r }) => r),
    totalUsd: total,
    paidUsd,
    remainingUsd,
    deadlineAt: deadlineAt.toISOString(),
    overdue: !settled && today > dayKey(deadlineAt),
    penaltyUsd: round2(down * toNum(layaway.penaltyPct) / 100),
    next,
  }
}

/**
 * Valida términos de apartado contra el total. Devuelve mensaje de error o null.
 * @param {{ downPaymentUsd: number, installments: number, everyDays: number, deadlineDays: number, penaltyPct: number }} t
 * @param {number} totalUsd
 */
export function layawayTermsError(t, totalUsd) {
  if (!(t.downPaymentUsd > 0) || t.downPaymentUsd >= totalUsd) return 'La inicial debe ser mayor a 0 y menor al total'
  if (!Number.isInteger(t.installments) || t.installments < 1) return 'Número de cuotas inválido'
  if (!Number.isInteger(t.everyDays) || t.everyDays < 1) return 'Frecuencia de cuotas inválida'
  if (!Number.isInteger(t.deadlineDays) || t.deadlineDays < t.installments * t.everyDays) {
    return 'El plazo debe cubrir todas las cuotas'
  }
  if (!(t.penaltyPct >= 0 && t.penaltyPct <= 100)) return 'Penalidad inválida'
  return null
}

export const LAYAWAY_DEFAULTS = { installments: 4, everyDays: 7, deadlineDays: 30, penaltyPct: 20 }

/** N° de contrato de apartado, 5 dígitos (igual que el PDF). Null si la venta no es apartado. */
export function saleCodeOf(sale) {
  const n = sale?.layaway?.number
  if (n == null) return null
  return String(n).padStart(5, '0')
}

/**
 * Normaliza `layaway` del body. null/undefined → venta normal.
 * @param {*} raw
 * @returns {{ layaway: null | { downPaymentUsd: number, installments: number, everyDays: number, deadlineDays: number, penaltyPct: number, serial: string|null }, error?: string }}
 */
export function normalizeLayaway(raw) {
  if (raw == null) return { layaway: null }
  if (typeof raw !== 'object') return { layaway: null, error: 'layaway inválido' }
  const serial = typeof raw.serial === 'string' ? raw.serial.trim() || null : null
  return {
    layaway: {
      downPaymentUsd: round2(Number(raw.downPaymentUsd)),
      installments: Number(raw.installments ?? LAYAWAY_DEFAULTS.installments),
      everyDays: Number(raw.everyDays ?? LAYAWAY_DEFAULTS.everyDays),
      deadlineDays: Number(raw.deadlineDays ?? LAYAWAY_DEFAULTS.deadlineDays),
      penaltyPct: Number(raw.penaltyPct ?? LAYAWAY_DEFAULTS.penaltyPct),
      serial,
    },
  }
}
