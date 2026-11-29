import { PAYMENT_METHODS } from '../sales/paymentMethods.js'
import { balanceUsdOf, round2 } from '../sales/balance.js'
import { layawaySchedule, saleCodeOf } from '../sales/layaway.js'
import { COMPANY, fmtDate, usd } from './layawayContractModel.js'

const num2 = new Intl.NumberFormat('es-VE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

function num(v) {
  if (v == null) return 0
  if (typeof v === 'number') return v
  if (typeof v === 'object' && typeof v.toNumber === 'function') return v.toNumber()
  return Number(v)
}

function itemName(it) {
  const name = [it.product?.name, it.variant?.name && `modelo: ${it.variant.name}`].filter(Boolean).join(', ')
  return name || 'Producto'
}

function paymentAmount(p) {
  if (p.currency === 'BS') return `Bs. ${num2.format(num(p.amount))} (USD ${num2.format(num(p.amountUsd))})`
  return usd(num(p.amountUsd))
}

function estado(row) {
  if (row.status === 'PARCIAL' && row.overdue) return 'Parcial (vencida)'
  const labels = { PAGADA: 'Pagada', PARCIAL: 'Parcial', VENCIDA: 'Vencida', PENDIENTE: 'Pendiente' }
  return labels[row.status] ?? row.status
}

/**
 * Comprobante de venta para el cliente (contado o apartado). Sin cláusulas.
 * @param {object} sale venta serializada
 * @param {Date|string|number} [now]
 */
export function saleReceiptModel(sale, now = new Date()) {
  const code = saleCodeOf(sale)
  const customer = sale.customer ?? {}
  const payments = [...(sale.payments ?? [])].sort((a, b) => new Date(a.paidAt) - new Date(b.paidAt))
  const balance = balanceUsdOf(sale)
  const paidUsd = round2(num(sale.totalUsd) - balance)

  let schedule = null
  if (sale.layaway) {
    const computed = layawaySchedule({
      totalUsd: sale.totalUsd,
      layaway: sale.layaway,
      payments,
      now,
    })
    schedule = {
      header: ['Cuota', 'Fecha', 'Monto', 'Pagado', 'Estado'],
      rows: computed.rows.map((r) => [
        r.label,
        fmtDate(r.dueAt),
        num2.format(r.expectedUsd),
        num2.format(r.paidUsd),
        estado(r),
      ]),
      note: code
        ? `Este comprobante no sustituye el contrato de apartado N° ${code}.`
        : 'Este comprobante no sustituye el contrato de apartado.',
    }
  }

  return {
    company: COMPANY,
    title: 'Comprobante de venta',
    code,
    date: fmtDate(sale.createdAt),
    customerName: customer.name ?? `${customer.firstName ?? ''} ${customer.lastName ?? ''}`.trim(),
    customerPhone: customer.phone ?? '',
    items: (sale.items ?? []).map((it) => ({
      product: itemName(it),
      qty: String(it.quantity),
      unitPrice: usd(num(it.unitPriceUsd)),
      subtotal: usd(num(it.subtotalUsd)),
    })),
    total: usd(num(sale.totalUsd)),
    payments: payments.map((p) => ({
      date: fmtDate(p.paidAt),
      method: PAYMENT_METHODS[p.method]?.label ?? p.method ?? '—',
      amount: paymentAmount(p),
    })),
    paid: usd(paidUsd),
    balance: usd(balance),
    schedule,
  }
}
