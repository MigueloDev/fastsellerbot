import { it } from 'node:test'
import assert from 'node:assert/strict'
import { sellerCanAccess } from './roles.js'

it('el vendedor consulta cuotas por vencer, etiquetas y el comprobante', () => {
  assert.equal(sellerCanAccess('GET', '/sales/layaway-due'), true)
  assert.equal(sellerCanAccess('GET', '/tags'), true)
  assert.equal(sellerCanAccess('PUT', '/sales/abc/tags'), true)
  assert.equal(sellerCanAccess('GET', '/sales/abc/receipt.pdf'), true)
  assert.equal(sellerCanAccess('GET', '/sales/abc/receipt-link'), true)
})

it('crear o borrar etiquetas sigue siendo de admin', () => {
  assert.equal(sellerCanAccess('POST', '/tags'), false)
  assert.equal(sellerCanAccess('PATCH', '/tags/abc'), false)
  assert.equal(sellerCanAccess('DELETE', '/tags/abc'), false)
  assert.equal(sellerCanAccess('GET', '/public/receipts/token'), false)
})
