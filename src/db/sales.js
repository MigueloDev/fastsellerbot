import { prisma } from './client.js'
import { applyMovementsInTx, assertAvailableInTx, StockError } from './stock.js'
import { currencyFor, PAYMENT_METHODS } from '../sales/paymentMethods.js'
import { parsePaidAt, resolvePaymentQuote } from '../sales/paymentRate.js'
import {
  balanceUsdOf,
  isSettled,
  remainingFixedBs,
  round2,
  settleCreditUsd,
  BS_BALANCE_TOLERANCE,
  PAYMENT_TOLERANCE,
} from '../sales/balance.js'
import { bsLineToUsd, pickTierPrice, qtyByProduct } from '../sales/pricing.js'
import { saleProfitOf } from '../sales/profit.js'
import { chargesTotals, normalizeCharge, normalizeDelivery } from '../sales/charges.js'
import { layawaySchedule, layawayTermsError, normalizeLayaway } from '../sales/layaway.js'
import { layawayDueItems } from '../sales/layawayDue.js'
import { saleTagFilter, tagIdsFromCsv } from '../sales/tags.js'
import { readRate } from '../rates/store.js'
import { paymentStatesWhere } from '../sales/paymentState.js'
import { getRateById, listRatesUpTo } from './rates.js'
import { stampClosingProfitIfNeeded } from './currencyPurchases.js'
import { applyCashMovementInTx } from '../cash/apply.js'
import { assertAccountForPayment } from '../cash/movement.js'

export class SaleError extends Error {
  /**
   * @param {number} status
   * @param {string} message
   * @param {object} [extra]
   */
  constructor(status, message, extra = null) {
    super(message)
    this.name = 'SaleError'
    this.status = status
    this.extra = extra
  }
}

const SALE_INCLUDE = {
  customer: true,
  items: {
    include: {
      product: { select: { id: true, name: true, sku: true, active: true } },
      variant: { select: { id: true, name: true, sku: true, active: true } },
    },
  },
  charges: { orderBy: { createdAt: 'asc' } },
  payments: { orderBy: { paidAt: 'asc' } },
  layaway: true,
  saleTags: { include: { tag: { select: { id: true, name: true, color: true } } } },
}

function toNum(v) {
  if (v == null) return 0
  if (typeof v === 'number') return v
  if (typeof v === 'object' && typeof v.toNumber === 'function') return v.toNumber()
  return Number(v)
}

function serializeSale(row) {
  if (!row) return null
  const items = (row.items ?? []).map((it) => ({
    ...it,
    unitPriceUsd: toNum(it.unitPriceUsd),
    unitPriceBs: it.unitPriceBs != null ? toNum(it.unitPriceBs) : null,
    unitCostUsd: it.unitCostUsd != null ? toNum(it.unitCostUsd) : null,
    subtotalUsd: toNum(it.subtotalUsd),
  }))
  const { evidencePath, saleTags, ...rowWithoutEvidence } = row
  const base = {
    ...rowWithoutEvidence,
    hasEvidence: Boolean(evidencePath),
    tags: (saleTags ?? [])
      .filter((st) => st?.tag)
      .map((st) => ({ id: st.tag.id, name: st.tag.name, color: st.tag.color ?? null }))
      .sort((a, b) => a.name.localeCompare(b.name, 'es')),
    totalUsd: toNum(row.totalUsd),
    deliveryLat: row.deliveryLat != null ? toNum(row.deliveryLat) : null,
    deliveryLng: row.deliveryLng != null ? toNum(row.deliveryLng) : null,
    items,
    charges: (row.charges ?? []).map((c) => ({ ...c, amountUsd: toNum(c.amountUsd) })),
    payments: (row.payments ?? []).map((p) => {
      const { receiptPath, ...rest } = p
      return {
        ...rest,
        amount: toNum(p.amount),
        amountUsd: toNum(p.amountUsd),
        rateUsed: p.rateUsed != null ? toNum(p.rateUsed) : null,
        hasReceipt: Boolean(receiptPath),
      }
    }),
  }
  const layaway = row.layaway
    ? { ...row.layaway, downPaymentUsd: toNum(row.layaway.downPaymentUsd), penaltyPct: toNum(row.layaway.penaltyPct) }
    : null
  return {
    ...base,
    layaway,
    schedule: layaway ? layawaySchedule({ totalUsd: base.totalUsd, layaway, payments: base.payments }) : null,
    ...saleProfitOf(base),
  }
}

/**
 * Términos de apartado de create/update. undefined = no tocar (PATCH), null = venta normal.
 * El contrato exige cédula del cliente.
 */
function parseLayaway(raw, totalUsd, customer) {
  if (raw === undefined) return undefined
  const { layaway, error } = normalizeLayaway(raw)
  if (error) throw new SaleError(422, error)
  if (!layaway) return null
  const termsError = layawayTermsError(layaway, totalUsd)
  if (termsError) throw new SaleError(422, termsError)
  if (!customer.cedula) throw new SaleError(422, 'El apartado requiere la cédula del cliente')
  return layaway
}

/**
 * Misma BCV live redondeada que `addPayment` usa al cobrar.
 * @returns {Promise<number>}
 */
async function liveBcvRate() {
  const quote = await readRate('BCV')
  if (!quote || !(quote.rate > 0)) {
    throw new SaleError(422, 'Sin tasa BCV para convertir el precio en Bs')
  }
  return round2(quote.rate)
}

/**
 * @param {any} tx
 * @param {'REF_USD'|'REF_BS'} priceRef
 * @param {Array<{productId:string, variantId?:string|null, quantity:number, unitPriceUsd?:number, unitPriceBs?:number}>} items
 * @param {number|null} [bcvRate] tasa live; obligatoria si algún ítem trae unitPriceBs
 */
async function resolveSaleItems(tx, priceRef, items, bcvRate = null) {
  const totalsByProduct = qtyByProduct(items)
  const resolved = []
  for (const raw of items) {
    const quantity = raw.quantity
    if (!Number.isInteger(quantity) || quantity < 1) {
      throw new SaleError(422, 'quantity debe ser entero ≥ 1')
    }
    const productId = raw.productId
    const variantId = raw.variantId ?? null
    if (!productId) throw new SaleError(422, 'productId es requerido')

    const product = await tx.product.findUnique({
      where: { id: productId },
      include: {
        variants: true,
        prices: { where: { active: true } },
      },
    })
    if (!product || !product.active) {
      throw new SaleError(422, `Producto no encontrado o inactivo: ${productId}`)
    }

    const activeVariants = product.variants.filter((v) => v.active)
    if (activeVariants.length > 0) {
      if (!variantId) {
        throw new SaleError(422, 'variantId es requerido para productos con variantes')
      }
      const variant = activeVariants.find((v) => v.id === variantId)
      if (!variant) throw new SaleError(422, 'Variante no encontrada o inactiva')
    } else if (variantId) {
      throw new SaleError(422, 'variantId debe ser null para productos sin variantes')
    }

    let unitPriceUsd
    let unitPriceBs = null
    let subtotalUsd
    if (raw.unitPriceBs != null) {
      if (raw.unitPriceUsd != null) {
        throw new SaleError(422, 'No se puede enviar unitPriceUsd y unitPriceBs a la vez')
      }
      if (priceRef !== 'REF_BS') {
        throw new SaleError(422, 'unitPriceBs solo aplica con priceRef REF_BS')
      }
      const bs = Number(raw.unitPriceBs)
      if (!Number.isFinite(bs) || !(bs > 0)) {
        throw new SaleError(422, 'unitPriceBs debe ser > 0')
      }
      if (!(bcvRate > 0)) {
        throw new SaleError(422, 'Sin tasa BCV para convertir el precio en Bs')
      }
      const priced = bsLineToUsd(bs, quantity, bcvRate)
      if (!priced) throw new SaleError(422, 'unitPriceBs debe ser > 0')
      unitPriceUsd = priced.unitPriceUsd
      unitPriceBs = round2(bs)
      subtotalUsd = priced.subtotalUsd
    } else if (raw.unitPriceUsd != null) {
      const override = Number(raw.unitPriceUsd)
      if (!Number.isFinite(override) || !(override > 0)) {
        throw new SaleError(422, 'unitPriceUsd debe ser > 0')
      }
      unitPriceUsd = round2(override)
      subtotalUsd = round2(unitPriceUsd * quantity)
    } else {
      const tierQty = totalsByProduct.get(productId) ?? quantity
      const amount = pickTierPrice(product.prices, priceRef, tierQty)
      if (amount == null) {
        throw new SaleError(422, `Sin precio ${priceRef} para ${product.name}`)
      }
      unitPriceUsd = round2(amount)
      subtotalUsd = round2(unitPriceUsd * quantity)
    }

    const purchaseCost = toNum(product.purchasePriceUsd)
    if (purchaseCost == null || !(purchaseCost > 0)) {
      throw new SaleError(
        422,
        `Producto sin precio de compra: ${product.name}. Edite el producto y asigne purchasePriceUsd.`,
      )
    }
    const unitCostUsd = round2(purchaseCost)

    resolved.push({ productId, variantId, quantity, unitPriceUsd, unitPriceBs, unitCostUsd, subtotalUsd })
  }
  return resolved
}

/**
 * Valida entrega + cargos de create/update. undefined = no tocar (PATCH).
 * @param {*} delivery
 * @param {*} charges
 */
function parseSaleExtras(delivery, charges) {
  let parsedDelivery
  if (delivery !== undefined) {
    const d = normalizeDelivery(delivery)
    if (d.error) throw new SaleError(422, d.error)
    parsedDelivery = d.delivery
  }
  if (charges === undefined) return { delivery: parsedDelivery, charges: undefined }
  if (!Array.isArray(charges)) throw new SaleError(422, 'charges debe ser un arreglo')
  const parsed = charges.map((raw) => {
    const c = normalizeCharge(raw)
    if (c.error) throw new SaleError(422, c.error)
    return c.charge
  })
  return { delivery: parsedDelivery, charges: parsed }
}

/** Invariante: totalUsd = Σ subtotales de ítems + Σ cargos cobrados al cliente. */
function saleTotalOf(resolvedItems, charges) {
  const itemsUsd = resolvedItems.reduce((s, it) => s + toNum(it.subtotalUsd), 0)
  return round2(itemsUsd + chargesTotals(charges).billedUsd)
}

/** Recuerda la última dirección de entrega en el cliente para precargarla. */
async function rememberCustomerAddress(tx, customerId, delivery) {
  if (!delivery || delivery.deliveryType === 'RETIRO') return
  await tx.customer.update({
    where: { id: customerId },
    data: {
      address: delivery.deliveryAddress,
      addressReference: delivery.deliveryReference,
      lat: delivery.deliveryLat,
      lng: delivery.deliveryLng,
    },
  })
}

function assertSaleInput({ customerId, priceRef, items }) {
  if (!customerId) throw new SaleError(422, 'customerId es requerido')
  if (!['REF_USD', 'REF_BS'].includes(priceRef)) {
    throw new SaleError(422, 'priceRef inválido')
  }
  if (!Array.isArray(items) || items.length < 1) {
    throw new SaleError(422, 'La venta requiere al menos un ítem')
  }
}

/**
 * @param {{ clientId?: string|null, customerId: string, priceRef: 'REF_USD'|'REF_BS', items: Array<{productId:string, variantId?:string|null, quantity:number, unitPriceUsd?:number, unitPriceBs?:number}>, note?: string|null, agentName?: string|null, sellerId?: string|null }} input
 */
export async function createSale(input) {
  const {
    clientId = null,
    customerId,
    priceRef,
    items,
    note = null,
    agentName = null,
    sellerId = null,
    delivery,
    charges,
    layaway: layawayInput,
  } = input
  assertSaleInput({ customerId, priceRef, items })
  const extras = parseSaleExtras(delivery ?? null, charges ?? [])
  // Una sola lectura: todas las líneas Bs de esta venta usan la misma tasa.
  const bcvRate =
    priceRef === 'REF_BS' && items.some((it) => it?.unitPriceBs != null)
      ? await liveBcvRate()
      : null

  const sale = await prisma.$transaction(async (tx) => {
    const customer = await tx.customer.findUnique({ where: { id: customerId } })
    if (!customer || !customer.active) {
      throw new SaleError(422, 'Cliente no encontrado o inactivo')
    }

    const resolved = await resolveSaleItems(tx, priceRef, items, bcvRate)
    const totalUsd = saleTotalOf(resolved, extras.charges)
    const layaway = parseLayaway(layawayInput ?? null, totalUsd, customer)

    // La venta reserva, no descuenta: el SALIDA se escribe al entregar.
    await assertAvailableInTx(tx, resolved)
    await rememberCustomerAddress(tx, customerId, extras.delivery)

    const created = await tx.sale.create({
      data: {
        clientId: clientId || null,
        customerId,
        priceRef,
        totalUsd,
        note: note?.trim() || null,
        agentName,
        sellerId,
        status: 'PENDIENTE',
        ...extras.delivery,
        charges: { create: extras.charges.map((c) => ({ ...c, agentName })) },
        ...(layaway ? { layaway: { create: layaway } } : {}),
        items: {
          create: resolved.map((it) => ({
            productId: it.productId,
            variantId: it.variantId,
            quantity: it.quantity,
            unitPriceUsd: it.unitPriceUsd,
            unitPriceBs: it.unitPriceBs,
            unitCostUsd: it.unitCostUsd,
            subtotalUsd: it.subtotalUsd,
          })),
        },
      },
    })

    return tx.sale.findUnique({
      where: { id: created.id },
      include: SALE_INCLUDE,
    })
  })

  return serializeSale(sale)
}

/**
 * @param {string} clientId
 */
export async function findSaleByClientId(clientId) {
  const sale = await prisma.sale.findUnique({
    where: { clientId },
    include: SALE_INCLUDE,
  })
  return serializeSale(sale)
}

/**
 * Corrige venta PENDIENTE, sin pagos y sin entregar. Solo cambia la reserva:
 * no hay movimientos que reescribir porque el stock aún no salió.
 * @param {string} saleId
 * @param {{ customerId: string, priceRef: 'REF_USD'|'REF_BS', items: Array<{productId:string, variantId?:string|null, quantity:number, unitPriceUsd?:number, unitPriceBs?:number}>, note?: string|null, agentName?: string|null }} input
 */
export async function updateSale(saleId, input) {
  const { customerId, priceRef, items, note = null, agentName = null, delivery, charges, layaway: layawayInput } = input
  assertSaleInput({ customerId, priceRef, items })
  const extras = parseSaleExtras(delivery, charges)
  const bcvRate =
    priceRef === 'REF_BS' && items.some((it) => it?.unitPriceBs != null)
      ? await liveBcvRate()
      : null

  const sale = await prisma.$transaction(async (tx) => {
    const current = await tx.sale.findUnique({
      where: { id: saleId },
      include: { items: true, payments: true, charges: true },
    })
    if (!current) throw new SaleError(404, 'Venta no encontrada')
    if (current.status === 'ANULADA') throw new SaleError(422, 'Venta anulada')
    if (current.status !== 'PENDIENTE') {
      throw new SaleError(422, 'Solo se puede editar una venta pendiente')
    }
    if (current.payments.length > 0) {
      throw new SaleError(
        409,
        'No se puede editar una venta con pagos. Gestione la devolución fuera del sistema y anote en note.',
      )
    }
    if (current.deliveryStatus === 'ENTREGADA') {
      throw new SaleError(
        409,
        'No se puede editar una venta ya entregada. Revierta la entrega primero.',
      )
    }

    const customer = await tx.customer.findUnique({ where: { id: customerId } })
    if (!customer || !customer.active) {
      throw new SaleError(422, 'Cliente no encontrado o inactivo')
    }

    const resolved = await resolveSaleItems(tx, priceRef, items, bcvRate)
    const totalUsd = saleTotalOf(resolved, extras.charges ?? current.charges)
    const layaway = parseLayaway(layawayInput, totalUsd, customer)

    // La reserva vieja de esta misma venta no cuenta contra la nueva
    await assertAvailableInTx(tx, resolved, { excludeSaleId: saleId })
    await rememberCustomerAddress(tx, customerId, extras.delivery)

    await tx.saleItem.deleteMany({ where: { saleId } })
    if (extras.charges) await tx.saleCharge.deleteMany({ where: { saleId } })
    // Editar términos conserva N° de contrato y fecha de firma.
    if (layaway === null) await tx.saleLayaway.deleteMany({ where: { saleId } })
    if (layaway) {
      await tx.saleLayaway.upsert({ where: { saleId }, create: { saleId, ...layaway }, update: layaway })
    }
    await tx.sale.update({
      where: { id: saleId },
      data: {
        customerId,
        priceRef,
        totalUsd,
        note: note?.trim() || null,
        ...extras.delivery,
        ...(extras.charges
          ? { charges: { create: extras.charges.map((c) => ({ ...c, agentName })) } }
          : {}),
        items: {
          create: resolved.map((it) => ({
            productId: it.productId,
            variantId: it.variantId,
            quantity: it.quantity,
            unitPriceUsd: it.unitPriceUsd,
            unitPriceBs: it.unitPriceBs,
            unitCostUsd: it.unitCostUsd,
            subtotalUsd: it.subtotalUsd,
          })),
        },
      },
    })

    return tx.sale.findUnique({
      where: { id: saleId },
      include: SALE_INCLUDE,
    })
  })

  return serializeSale(sale)
}

/**
 * Un cargo cobrado al cliente cambia totalUsd → mismas reglas que editar (PENDIENTE, sin pagos).
 * Un gasto interno solo afecta la ganancia → permitido en cualquier venta no anulada.
 */
function assertChargeEditable(sale, billedToCustomer) {
  if (!sale) throw new SaleError(404, 'Venta no encontrada')
  if (sale.status === 'ANULADA') throw new SaleError(422, 'Venta anulada')
  if (!billedToCustomer) return
  if (sale.status !== 'PENDIENTE' || sale.payments.length > 0) {
    throw new SaleError(
      409,
      'Un costo cobrado al cliente solo se puede cambiar en ventas pendientes sin pagos. Regístrelo como gasto interno.',
    )
  }
}

/**
 * @param {string} saleId
 * @param {{ kind: string, description?: string|null, amountUsd: number, billedToCustomer?: boolean, agentName?: string|null }} input
 */
export async function addSaleCharge(saleId, input) {
  const parsed = normalizeCharge(input)
  if (parsed.error) throw new SaleError(422, parsed.error)
  const { charge } = parsed

  const sale = await prisma.$transaction(async (tx) => {
    const current = await tx.sale.findUnique({ where: { id: saleId }, include: { payments: true } })
    assertChargeEditable(current, charge.billedToCustomer)
    await tx.saleCharge.create({ data: { ...charge, saleId, agentName: input.agentName ?? null } })
    if (charge.billedToCustomer) {
      await tx.sale.update({
        where: { id: saleId },
        data: { totalUsd: round2(toNum(current.totalUsd) + charge.amountUsd) },
      })
    }
    return tx.sale.findUnique({ where: { id: saleId }, include: SALE_INCLUDE })
  })
  return serializeSale(sale)
}

/**
 * @param {string} saleId
 * @param {string} chargeId
 */
export async function deleteSaleCharge(saleId, chargeId) {
  const sale = await prisma.$transaction(async (tx) => {
    const charge = await tx.saleCharge.findUnique({ where: { id: chargeId } })
    if (!charge || charge.saleId !== saleId) throw new SaleError(404, 'Costo no encontrado')
    const current = await tx.sale.findUnique({ where: { id: saleId }, include: { payments: true } })
    assertChargeEditable(current, charge.billedToCustomer)
    await tx.saleCharge.delete({ where: { id: chargeId } })
    if (charge.billedToCustomer) {
      await tx.sale.update({
        where: { id: saleId },
        data: { totalUsd: round2(toNum(current.totalUsd) - toNum(charge.amountUsd)) },
      })
    }
    return tx.sale.findUnique({ where: { id: saleId }, include: SALE_INCLUDE })
  })
  return serializeSale(sale)
}

/**
 * Cambia tipo/dirección de entrega sin tocar montos. Solo antes de entregar.
 * @param {string} saleId
 * @param {*} delivery
 */
export async function updateSaleDelivery(saleId, delivery) {
  const parsed = normalizeDelivery(delivery)
  if (parsed.error) throw new SaleError(422, parsed.error)

  const sale = await prisma.$transaction(async (tx) => {
    const current = await tx.sale.findUnique({ where: { id: saleId } })
    if (!current) throw new SaleError(404, 'Venta no encontrada')
    if (current.status === 'ANULADA') throw new SaleError(422, 'Venta anulada')
    if (current.deliveryStatus === 'ENTREGADA') {
      throw new SaleError(409, 'La venta ya fue entregada')
    }
    await rememberCustomerAddress(tx, current.customerId, parsed.delivery)
    return tx.sale.update({ where: { id: saleId }, data: parsed.delivery, include: SALE_INCLUDE })
  })
  return serializeSale(sale)
}

/**
 * @param {string} saleId
 * @param {{
 *   clientId?: string|null,
 *   method: string,
 *   amount: number,
 *   note?: string|null,
 *   agentName?: string|null,
 *   receiptPath?: string|null,
 *   rateId?: string|null,
 *   accountId: string,
 *   paidAt?: string|null,
 * }} input
 */
export async function addPayment(saleId, input) {
  const {
    clientId = null,
    method,
    amount,
    note = null,
    agentName = null,
    receiptPath = null,
    rateId = null,
    accountId,
    paidAt: paidAtRaw = null,
  } = input

  if (!PAYMENT_METHODS[method]) throw new SaleError(422, `Método inválido: ${method}`)
  if (typeof amount !== 'number' || !(amount > 0)) {
    throw new SaleError(422, 'amount debe ser > 0')
  }
  if (!accountId) throw new SaleError(422, 'accountId es requerido')

  const parsedPaidAt = parsePaidAt(paidAtRaw)
  if (parsedPaidAt.error) {
    throw new SaleError(parsedPaidAt.error.status, parsedPaidAt.error.message)
  }
  const paidAt = parsedPaidAt.paidAt
  const explicitPaidAt = Boolean(paidAtRaw)

  const currency = currencyFor(method)
  // Snapshot BCV on every payment (audit); BS conversion uses same quote.
  // Live balanceBs still comes from readRate in balanceView, not this snapshot.
  // rateId permite fijar una tasa histórica (p. ej. pago de ayer cargado hoy);
  // paidAt explícito (pago offline sincronizado tarde) usa la BCV vigente en
  // ese momento en vez de la live.
  const resolvedQuote = await resolvePaymentQuote(
    rateId,
    {
      getById: getRateById,
      readLive: () => readRate('BCV'),
      listUpTo: (at) => listRatesUpTo('BCV', at, 1),
    },
    explicitPaidAt ? paidAt : undefined,
  )
  if (resolvedQuote.error) {
    throw new SaleError(resolvedQuote.error.status, resolvedQuote.error.message)
  }
  const rateUsed = round2(resolvedQuote.quote.rate)
  const rateSource = 'BCV'
  const rawAmountUsd =
    currency === 'BS' ? round2(amount / rateUsed) : round2(amount)

  const sale = await prisma.$transaction(async (tx) => {
    const current = await tx.sale.findUnique({
      where: { id: saleId },
      include: { payments: true, items: true, charges: true },
    })
    if (!current) throw new SaleError(404, 'Venta no encontrada')
    if (current.status === 'ANULADA') throw new SaleError(422, 'Venta anulada')
    if (current.status === 'PAGADA') throw new SaleError(422, 'Venta ya está pagada')

    const serialized = serializeSale(current)
    const balance = balanceUsdOf(serialized)
    const fixedRemaining = remainingFixedBs(serialized, rateUsed)
    let amountUsd
    if (currency === 'BS' && fixedRemaining != null) {
      const paidBs = round2(amount)
      if (paidBs - fixedRemaining > BS_BALANCE_TOLERANCE) {
        throw new SaleError(
          422,
          `Pago excede el saldo (saldo Bs ${fixedRemaining.toFixed(2)}, pago Bs ${paidBs.toFixed(2)})`,
        )
      }
      // ponytail: si los Bs cubren la deuda fija, el libro USD se cierra aunque la tasa se haya movido. El efectivo registra los Bs reales; amountUsd absorbe la diferencia.
      if (fixedRemaining - paidBs <= BS_BALANCE_TOLERANCE) {
        amountUsd = balance
      } else {
        if (rawAmountUsd - balance > PAYMENT_TOLERANCE) {
          throw new SaleError(
            422,
            `Pago excede el saldo (saldo $${balance.toFixed(2)}, pago $${rawAmountUsd.toFixed(2)})`,
          )
        }
        amountUsd = settleCreditUsd(rawAmountUsd, balance)
      }
    } else {
      if (rawAmountUsd - balance > PAYMENT_TOLERANCE) {
        throw new SaleError(
          422,
          `Pago excede el saldo (saldo $${balance.toFixed(2)}, pago $${rawAmountUsd.toFixed(2)})`,
        )
      }
      // ponytail: absorbe ≤$0.10 de redondeo Bs→USD para libro en $0 exacto
      amountUsd = settleCreditUsd(rawAmountUsd, balance)
    }

    const account = await tx.cashAccount.findUnique({ where: { id: accountId } })
    assertAccountForPayment(account, currency)

    const payment = await tx.payment.create({
      data: {
        clientId: clientId || null,
        saleId,
        accountId,
        method,
        currency,
        amount: round2(amount),
        amountUsd,
        rateUsed,
        rateSource,
        note: note?.trim() || null,
        agentName,
        receiptPath: receiptPath || null,
        paidAt,
      },
    })

    await applyCashMovementInTx(tx, {
      accountId,
      type: 'ENTRADA',
      amount: round2(amount),
      note: note?.trim() || null,
      agentName,
      paymentId: payment.id,
      // El movimiento de caja sigue el paidAt del pago (offline o live), así
      // el estado de cuenta y "Cobrado" cuadran con la misma fecha.
      createdAt: paidAt,
    })

    const withPayments = await tx.sale.findUnique({
      where: { id: saleId },
      include: SALE_INCLUDE,
    })
    const remaining = balanceUsdOf(serializeSale(withPayments))
    if (isSettled(remaining)) {
      const paid = await tx.sale.update({
        where: { id: saleId },
        data: { status: 'PAGADA' },
        include: SALE_INCLUDE,
      })
      // Bs ya convertidos con abonos: estampa profit en la última compra
      await stampClosingProfitIfNeeded(tx, saleId)
      return paid
    }
    return withPayments
  }, { timeout: 10_000 })

  return serializeSale(sale)
}

/**
 * @param {string} clientId
 * @returns {Promise<{ id: string, saleId: string } | null>}
 */
export async function findPaymentByClientId(clientId) {
  const row = await prisma.payment.findUnique({
    where: { clientId },
    select: { id: true, saleId: true },
  })
  return row
}

/**
 * @param {string} paymentId
 * @returns {Promise<{ id: string, saleId: string, receiptPath: string|null } | null>}
 */
export async function findPaymentReceipt(paymentId) {
  const row = await prisma.payment.findUnique({
    where: { id: paymentId },
    select: { id: true, saleId: true, receiptPath: true },
  })
  return row
}

/**
 * @param {string} paymentId
 * @param {string} receiptPath
 * @returns {Promise<{ saleId: string, previousPath: string|null }>}
 */
export async function setPaymentReceiptPath(paymentId, receiptPath) {
  if (!receiptPath) throw new SaleError(422, 'receiptPath es requerido')
  const current = await prisma.payment.findUnique({
    where: { id: paymentId },
    select: { id: true, saleId: true, receiptPath: true },
  })
  if (!current) throw new SaleError(404, 'Pago no encontrado')
  await prisma.payment.update({
    where: { id: paymentId },
    data: { receiptPath },
  })
  return { saleId: current.saleId, previousPath: current.receiptPath }
}

/**
 * @param {string} paymentId
 * @returns {Promise<{ saleId: string, previousPath: string }>}
 */
export async function clearPaymentReceipt(paymentId) {
  const current = await prisma.payment.findUnique({
    where: { id: paymentId },
    select: { id: true, saleId: true, receiptPath: true },
  })
  if (!current) throw new SaleError(404, 'Pago no encontrado')
  if (!current.receiptPath) {
    throw new SaleError(404, 'Este pago no tiene comprobante')
  }
  await prisma.payment.update({
    where: { id: paymentId },
    data: { receiptPath: null },
  })
  return { saleId: current.saleId, previousPath: current.receiptPath }
}

/**
 * @param {string} saleId
 * @returns {Promise<{ saleId: string, evidencePath: string } | null>}
 */
export async function findSaleEvidence(saleId) {
  const row = await prisma.sale.findUnique({
    where: { id: saleId },
    select: { id: true, evidencePath: true },
  })
  if (!row) return null
  return { saleId: row.id, evidencePath: row.evidencePath }
}

/**
 * Reemplaza (o adjunta) la evidencia de una venta. Idempotente por
 * naturaleza: subir de nuevo solo cambia el path y borra el objeto viejo.
 * @param {string} saleId
 * @param {string} evidencePath
 * @returns {Promise<{ previousPath: string|null }>}
 */
export async function setSaleEvidencePath(saleId, evidencePath) {
  const current = await prisma.sale.findUnique({
    where: { id: saleId },
    select: { id: true, status: true, evidencePath: true },
  })
  if (!current) throw new SaleError(404, 'Venta no encontrada')
  if (current.status === 'ANULADA') throw new SaleError(422, 'Venta anulada')
  await prisma.sale.update({ where: { id: saleId }, data: { evidencePath } })
  return { previousPath: current.evidencePath }
}

/**
 * @param {string} saleId
 * @param {{ agentName?: string|null }} opts
 */
export async function voidSale(saleId, { agentName = null } = {}) {
  const sale = await prisma.$transaction(async (tx) => {
    const current = await tx.sale.findUnique({
      where: { id: saleId },
      include: { items: true, payments: true },
    })
    if (!current) throw new SaleError(404, 'Venta no encontrada')
    if (current.status === 'ANULADA') throw new SaleError(422, 'Venta ya anulada')
    if (current.payments.length > 0) {
      throw new SaleError(
        409,
        'No se puede anular una venta con pagos. Gestione la devolución fuera del sistema y anote en note.',
      )
    }

    // Sin entregar no hay SALIDA que compensar: basta con soltar la reserva.
    if (current.deliveryStatus === 'ENTREGADA') {
      await applyMovementsInTx(
        tx,
        current.items.map((it) => ({
          productId: it.productId,
          variantId: it.variantId,
          type: 'ENTRADA',
          quantity: it.quantity,
          saleId: current.id,
          note: `anulación venta ${current.id}`,
        })),
        { agentName },
      )
    }

    return tx.sale.update({
      where: { id: saleId },
      data: { status: 'ANULADA' },
      include: SALE_INCLUDE,
    })
  })

  return serializeSale(sale)
}

/**
 * Entrega la mercancía: aquí (y solo aquí) sale el stock físico.
 * @param {string} saleId
 * @param {{ agentName?: string|null }} opts
 */
export async function deliverSale(saleId, { agentName = null } = {}) {
  const sale = await prisma.$transaction(async (tx) => {
    const current = await tx.sale.findUnique({
      where: { id: saleId },
      include: { items: true, layaway: true },
    })
    if (!current) throw new SaleError(404, 'Venta no encontrada')
    if (current.status === 'ANULADA') {
      throw new SaleError(409, 'No se puede entregar una venta anulada')
    }
    // Contrato de apartado, cláusula QUINTA: se entrega con el pago total.
    if (current.layaway && current.status !== 'PAGADA') {
      throw new SaleError(409, 'Un apartado solo se entrega cuando está pagado por completo')
    }
    if (current.deliveryStatus === 'ENTREGADA') {
      throw new SaleError(409, 'La venta ya fue entregada')
    }

    await applyMovementsInTx(
      tx,
      current.items.map((it) => ({
        productId: it.productId,
        variantId: it.variantId,
        type: 'SALIDA',
        quantity: it.quantity,
        saleId: current.id,
        note: `entrega venta ${current.id}`,
      })),
      { agentName },
    )

    return tx.sale.update({
      where: { id: saleId },
      data: {
        deliveryStatus: 'ENTREGADA',
        deliveredAt: new Date(),
        deliveredBy: agentName,
      },
      include: SALE_INCLUDE,
    })
  })

  return serializeSale(sale)
}

/**
 * Revierte una entrega marcada por error: devuelve el stock y vuelve a reservar.
 * @param {string} saleId
 * @param {{ agentName?: string|null }} opts
 */
export async function undeliverSale(saleId, { agentName = null } = {}) {
  const sale = await prisma.$transaction(async (tx) => {
    const current = await tx.sale.findUnique({
      where: { id: saleId },
      include: { items: true },
    })
    if (!current) throw new SaleError(404, 'Venta no encontrada')
    if (current.status === 'ANULADA') {
      throw new SaleError(409, 'Venta anulada')
    }
    if (current.deliveryStatus !== 'ENTREGADA') {
      throw new SaleError(409, 'La venta no está entregada')
    }

    await applyMovementsInTx(
      tx,
      current.items.map((it) => ({
        productId: it.productId,
        variantId: it.variantId,
        type: 'ENTRADA',
        quantity: it.quantity,
        saleId: current.id,
        note: `reversión entrega venta ${current.id}`,
      })),
      { agentName },
    )

    return tx.sale.update({
      where: { id: saleId },
      data: {
        deliveryStatus: 'POR_ENTREGAR',
        deliveredAt: null,
        deliveredBy: null,
      },
      include: SALE_INCLUDE,
    })
  })

  return serializeSale(sale)
}

export async function findSale(id) {
  const sale = await prisma.sale.findUnique({
    where: { id },
    include: SALE_INCLUDE,
  })
  return serializeSale(sale)
}

/**
 * CSV ("A,B") → `{ in: [...] }` filtrado contra los valores permitidos del enum.
 * @param {string | undefined} csv
 * @param {readonly string[]} allowed
 * @returns {{ in: string[] } | undefined}
 */
export function csvIn(csv, allowed) {
  if (!csv) return undefined
  const values = csv.split(',').map((v) => v.trim()).filter((v) => allowed.includes(v))
  return values.length > 0 ? { in: values } : undefined
}

/**
 * @param {{ status?: string, delivery?: string, deliveryType?: string, customerId?: string, sellerId?: string, tagId?: string, from?: string, to?: string, limit?: number, offset?: number }} filters
 */
export async function listSales({
  status,
  delivery,
  deliveryType,
  customerId,
  sellerId,
  tagId,
  from,
  to,
  limit = 50,
  offset = 0,
} = {}) {
  const take = Math.min(Math.max(Number(limit) || 50, 1), 100)
  const skip = Math.max(Number(offset) || 0, 0)
  const where = {}
  const statusOr = paymentStatesWhere(status)
  if (statusOr) where.OR = statusOr
  const deliveryIn = csvIn(delivery, ['POR_ENTREGAR', 'ENTREGADA'])
  if (deliveryIn) where.deliveryStatus = deliveryIn
  const deliveryTypeIn = csvIn(deliveryType, ['RETIRO', 'DELIVERY', 'FORANEA'])
  if (deliveryTypeIn) where.deliveryType = deliveryTypeIn
  if (customerId) where.customerId = customerId
  if (sellerId) where.sellerId = sellerId
  const tags = saleTagFilter(tagIdsFromCsv(tagId))
  if (tags) where.saleTags = tags
  if (from || to) {
    where.createdAt = {}
    if (from) where.createdAt.gte = new Date(from)
    if (to) where.createdAt.lte = new Date(to)
  }

  const [items, total] = await Promise.all([
    prisma.sale.findMany({
      where,
      include: SALE_INCLUDE,
      orderBy: { createdAt: 'desc' },
      take,
      skip,
    }),
    prisma.sale.count({ where }),
  ])

  return {
    items: items.map(serializeSale),
    total,
    limit: take,
    offset: skip,
  }
}

const LAYAWAY_DUE_INCLUDE = {
  customer: { select: { id: true, name: true, phone: true } },
  seller: { select: { id: true, name: true } },
  layaway: true,
  payments: { orderBy: { paidAt: 'asc' } },
}

/**
 * Cuotas de apartados abiertos, vencidas o por vencer. sellerId acota al vendedor.
 * ponytail: carga todos los abiertos y filtra en memoria; el vencimiento no está en SQL.
 * Si pasan de ~1k apartados abiertos, persistir la próxima cuota y filtrar ahí.
 */
export async function listLayawayDue({ sellerId, withinDays, now } = {}) {
  const where = { status: 'PENDIENTE', layaway: { isNot: null } }
  if (sellerId) where.sellerId = sellerId
  const rows = await prisma.sale.findMany({ where, include: LAYAWAY_DUE_INCLUDE })
  const sales = rows.map((row) => ({
    id: row.id,
    status: row.status,
    sellerId: row.sellerId,
    totalUsd: toNum(row.totalUsd),
    customer: row.customer,
    seller: row.seller,
    layaway: row.layaway && {
      ...row.layaway,
      downPaymentUsd: toNum(row.layaway.downPaymentUsd),
      penaltyPct: toNum(row.layaway.penaltyPct),
    },
    payments: row.payments.map((p) => ({
      amountUsd: toNum(p.amountUsd),
      amount: toNum(p.amount),
      paidAt: p.paidAt,
      currency: p.currency,
      method: p.method,
    })),
  }))
  return layawayDueItems(sales, { withinDays, now, sellerId })
}

/** Ventas PENDIENTE ordenadas por antigüedad (deuda vieja primero). */
export async function listReceivables() {
  const sales = await prisma.sale.findMany({
    where: { status: 'PENDIENTE' },
    include: SALE_INCLUDE,
    orderBy: { createdAt: 'asc' },
  })
  return sales.map(serializeSale)
}
