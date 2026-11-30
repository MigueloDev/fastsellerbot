import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { chargesTotals, normalizeCharge, parseLatLng, normalizeDelivery } from './charges.js'

describe('chargesTotals', () => {
  it('separa cobrados al cliente de gastos internos', () => {
    assert.deepEqual(
      chargesTotals([
        { amountUsd: 3, billedToCustomer: true },
        { amountUsd: 2, billedToCustomer: false },
        { amountUsd: '1.5' },
      ]),
      { billedUsd: 3, expensesUsd: 3.5 },
    )
  })
})

describe('normalizeCharge', () => {
  it('rechaza kind inválido y monto ≤ 0', () => {
    assert.ok(normalizeCharge({ kind: 'X', amountUsd: 1 }).error)
    assert.ok(normalizeCharge({ kind: 'COMISION', amountUsd: 0 }).error)
  })
  it('limpia y redondea', () => {
    assert.deepEqual(normalizeCharge({ kind: 'DELIVERY', amountUsd: '3.456', description: ' moto ', billedToCustomer: true }), {
      charge: { kind: 'DELIVERY', description: 'moto', amountUsd: 3.46, billedToCustomer: true },
    })
  })
})

describe('parseLatLng', () => {
  const caracas = { lat: 10.4806, lng: -66.9036 }
  it('acepta lat,lng y variantes de links de Google Maps', () => {
    assert.deepEqual(parseLatLng('10.4806, -66.9036'), caracas)
    assert.deepEqual(parseLatLng('https://www.google.com/maps/@10.4806,-66.9036,15z'), caracas)
    assert.deepEqual(parseLatLng('https://maps.google.com/?q=10.4806,-66.9036'), caracas)
    assert.deepEqual(parseLatLng('https://www.google.com/maps/search/?api=1&query=10.4806%2C-66.9036'), caracas)
    assert.deepEqual(parseLatLng('https://www.google.com/maps/place/X/data=!3d10.4806!4d-66.9036'), caracas)
  })
  it('null en texto sin coordenadas o fuera de rango', () => {
    assert.equal(parseLatLng('https://maps.app.goo.gl/abc123'), null)
    assert.equal(parseLatLng('Av. Libertador'), null)
    assert.equal(parseLatLng('95, 10'), null)
    assert.equal(parseLatLng('100%'), null)
  })
})

describe('normalizeDelivery', () => {
  it('RETIRO por defecto limpia dirección', () => {
    assert.equal(normalizeDelivery(undefined).delivery.deliveryType, 'RETIRO')
    assert.equal(normalizeDelivery({ type: 'RETIRO', address: 'x' }).delivery.deliveryAddress, null)
  })
  it('DELIVERY exige dirección o ubicación', () => {
    assert.ok(normalizeDelivery({ type: 'DELIVERY' }).error)
    assert.ok(normalizeDelivery({ type: 'DELIVERY', lat: 10 }).error)
    assert.equal(normalizeDelivery({ type: 'FORANEA', lat: 10, lng: -66 }).delivery.deliveryLat, 10)
  })
})
