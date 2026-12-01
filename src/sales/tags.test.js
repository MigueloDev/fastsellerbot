import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  parseTagColor,
  parseTagName,
  saleHasAnyTag,
  saleTagFilter,
  tagIdsFromCsv,
  tagReplacePlan,
} from './tags.js'

describe('etiquetas', () => {
  it('el filtro tagId es OR y se combina con el resto del where', () => {
    const ids = tagIdsFromCsv('a, b, a, ,b')
    assert.deepEqual(ids, ['a', 'b'])
    const where = {
      status: 'PENDIENTE',
      sellerId: 's1',
      saleTags: saleTagFilter(ids),
    }
    assert.deepEqual(where.saleTags, { some: { tagId: { in: ['a', 'b'] } } })
    assert.equal(saleHasAnyTag(['b', 'z'], where.saleTags.some.tagId.in), true)
    assert.equal(saleHasAnyTag(['z'], where.saleTags.some.tagId.in), false)
    assert.equal(saleHasAnyTag(['z'], tagIdsFromCsv('')), true)
    assert.equal(saleTagFilter([]), undefined)
  })

  it('PUT reemplaza: no conserva las que no vienen y no duplica', () => {
    const plan = tagReplacePlan(['a', 'b'], ['b', 'c', 'c', ' b '])
    assert.deepEqual(plan.tagIds, ['b', 'c'])
    assert.deepEqual(plan.remove, ['a'])
    assert.deepEqual(plan.add, ['c'])

    const cleared = tagReplacePlan(['a', 'b'], [])
    assert.deepEqual(cleared, { tagIds: [], remove: ['a', 'b'], add: [] })

    const same = tagReplacePlan(['a'], ['a'])
    assert.deepEqual(same, { tagIds: ['a'], remove: [], add: [] })

    assert.equal(tagReplacePlan(['a'], null).error, 'tagIds debe ser un arreglo')
  })

  it('el nombre no distingue mayúsculas y el color es #RRGGBB', () => {
    const a = parseTagName('  VIP  ')
    const b = parseTagName('vip')
    assert.equal(a.name, 'VIP')
    assert.equal(a.nameKey, b.nameKey)
    assert.equal(parseTagName('Hola   Mundo').nameKey, 'hola mundo')
    assert.equal(parseTagName('   ').error, 'El nombre es requerido')
    assert.ok(parseTagName('x'.repeat(41)).error)

    assert.deepEqual(parseTagColor('#A1b2C3'), { color: '#A1b2C3' })
    assert.deepEqual(parseTagColor(null), { color: null })
    assert.deepEqual(parseTagColor(''), { color: null })
    assert.ok(parseTagColor('rojo').error)
    assert.ok(parseTagColor('#abc').error)
  })
})
