import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { findOrCreate } from './idempotency.js'

function p2002() {
  const err = new Error('duplicate')
  err.code = 'P2002'
  return err
}

describe('findOrCreate', () => {
  it('sin clientId siempre crea', async () => {
    let createCalls = 0
    const { record, replayed } = await findOrCreate(null, {
      find: async () => assert.fail('no debe buscar'),
      create: async () => { createCalls++; return { id: 1 } },
    })
    assert.equal(createCalls, 1)
    assert.equal(replayed, false)
    assert.deepEqual(record, { id: 1 })
  })

  it('hit en find devuelve replay sin llamar create', async () => {
    let createCalls = 0
    const { record, replayed } = await findOrCreate('abc', {
      find: async () => ({ id: 'existing' }),
      create: async () => { createCalls++; return { id: 'new' } },
    })
    assert.equal(createCalls, 0)
    assert.equal(replayed, true)
    assert.deepEqual(record, { id: 'existing' })
  })

  it('miss + create ok crea normal', async () => {
    const { record, replayed } = await findOrCreate('abc', {
      find: async () => null,
      create: async () => ({ id: 'new' }),
    })
    assert.equal(replayed, false)
    assert.deepEqual(record, { id: 'new' })
  })

  it('carrera P2002 con find posterior da replay', async () => {
    let findCalls = 0
    const { record, replayed } = await findOrCreate('abc', {
      find: async () => {
        findCalls++
        return findCalls === 1 ? null : { id: 'won-the-race' }
      },
      create: async () => { throw p2002() },
    })
    assert.equal(replayed, true)
    assert.deepEqual(record, { id: 'won-the-race' })
  })

  it('P2002 de otro unique (sin match en find) se relanza', async () => {
    await assert.rejects(
      findOrCreate('abc', {
        find: async () => null,
        create: async () => { throw p2002() },
      }),
      (err) => err.code === 'P2002',
    )
  })

  it('error que no es P2002 se relanza', async () => {
    await assert.rejects(
      findOrCreate('abc', {
        find: async () => null,
        create: async () => { throw new Error('boom') },
      }),
      /boom/,
    )
  })
})
