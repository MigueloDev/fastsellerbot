import { it } from 'node:test'
import assert from 'node:assert/strict'
import { intToWords, usdToWords } from './numberToWords.js'

it('intToWords', () => {
  assert.equal(intToWords(0), 'CERO')
  assert.equal(intToWords(1), 'UNO')
  assert.equal(intToWords(21), 'VEINTIUNO')
  assert.equal(intToWords(45), 'CUARENTA Y CINCO')
  assert.equal(intToWords(100), 'CIEN')
  assert.equal(intToWords(101), 'CIENTO UNO')
  assert.equal(intToWords(1000), 'MIL')
  assert.equal(intToWords(21000), 'VEINTIÚN MIL')
  assert.equal(intToWords(1250), 'MIL DOSCIENTOS CINCUENTA')
  assert.equal(intToWords(2_000_001), 'DOS MILLONES UNO')
})

it('usdToWords', () => {
  assert.equal(usdToWords(125), 'CIENTO VEINTICINCO DÓLARES DE LOS ESTADOS UNIDOS DE AMÉRICA')
  assert.equal(usdToWords(1), 'UN DÓLAR DE LOS ESTADOS UNIDOS DE AMÉRICA')
  assert.equal(usdToWords(21), 'VEINTIÚN DÓLARES DE LOS ESTADOS UNIDOS DE AMÉRICA')
  assert.equal(usdToWords(1250.5), 'MIL DOSCIENTOS CINCUENTA DÓLARES CON 50/100 DE LOS ESTADOS UNIDOS DE AMÉRICA')
})
