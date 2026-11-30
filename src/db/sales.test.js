import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { csvIn } from './sales.js'

describe('csvIn', () => {
  const allowed = ['A', 'B', 'C']

  it('sin CSV devuelve undefined', () => {
    assert.equal(csvIn(undefined, allowed), undefined)
    assert.equal(csvIn('', allowed), undefined)
  })

  it('CSV con valores válidos', () => {
    assert.deepEqual(csvIn('A,B', allowed), { in: ['A', 'B'] })
  })

  it('ignora espacios y valores fuera del enum', () => {
    assert.deepEqual(csvIn(' A , Z , B ', allowed), { in: ['A', 'B'] })
  })

  it('todos los valores inválidos devuelve undefined', () => {
    assert.equal(csvIn('X,Y', allowed), undefined)
  })
})
