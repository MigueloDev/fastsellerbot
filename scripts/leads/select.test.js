import { test } from 'node:test'
import assert from 'node:assert/strict'
import { selectLeads, listCounts } from './select.js'

const DAY = 86400
const now = 100 * DAY * 1000

const store = {
  labels: { 1: 'Ventiladores', 2: 'Otros' },
  members: { 1: ['111@lid', '222@s.whatsapp.net', '444@s.whatsapp.net'], 2: ['333@s.whatsapp.net'] },
  aliases: { '111@lid': '111@s.whatsapp.net', '111@s.whatsapp.net': '111@lid' },
  chats: {
    // miembro vía alias (la lista lo trae como @lid, los mensajes como pn)
    '111@s.whatsapp.net': { name: 'Ana', messages: [
      { id: 'b', fromMe: true, text: 'cuesta 50', ts: 90 * DAY },
      { id: 'a', fromMe: false, text: 'precio?', ts: 89 * DAY },
    ] },
    '222@s.whatsapp.net': { name: 'Luis', messages: [{ id: 'c', fromMe: false, text: 'hola', ts: 97 * DAY }] },
    '333@s.whatsapp.net': { name: 'Otro', messages: [{ id: 'd', fromMe: false, text: 'x', ts: 99 * DAY }] },
    '444@s.whatsapp.net': { name: 'Vacío', messages: [] },
  },
}

test('selectLeads filtra por lista (sin importar mayúsculas), resuelve alias y calcula silencio', () => {
  const leads = selectLeads(store, ' ventiladores ', now)
  assert.deepEqual(leads.map((l) => l.jid).sort(), ['111@s.whatsapp.net', '222@s.whatsapp.net'])

  const ana = leads.find((l) => l.name === 'Ana')
  assert.deepEqual(ana.messages.map((m) => m.id), ['a', 'b'])
  assert.equal(ana.lastFrom, 'vendedor')
  assert.equal(ana.daysSilent, 10)

  const luis = leads.find((l) => l.name === 'Luis')
  assert.equal(luis.lastFrom, 'cliente')
  assert.equal(luis.daysSilent, 3)
})

test('selectLeads falla si la lista no existe', () => {
  assert.throws(() => selectLeads(store, 'Nope', now), /no encontrada/)
})

test('listCounts cuenta miembros por lista', () => {
  assert.deepEqual(listCounts(store), [{ name: 'Ventiladores', count: 3 }, { name: 'Otros', count: 1 }])
})
