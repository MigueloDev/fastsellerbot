// Lógica pura sobre data/chats.json: { labels, members, aliases, chats }

function labelIds(store, listName) {
  const wanted = listName.trim().toLowerCase()
  return Object.entries(store.labels)
    .filter(([, name]) => name.trim().toLowerCase() === wanted)
    .map(([id]) => id)
}

/** Chats de la lista `listName` con su historial ordenado y cuánto llevan en silencio. */
export function selectLeads(store, listName, now = Date.now()) {
  const ids = labelIds(store, listName)
  if (!ids.length) throw new Error(`Lista "${listName}" no encontrada`)

  // Un chat puede venir como @lid o @s.whatsapp.net: el alias cubre ambos.
  const members = new Set(ids.flatMap((id) => store.members[id] ?? []))
  for (const jid of [...members]) if (store.aliases[jid]) members.add(store.aliases[jid])

  return Object.entries(store.chats)
    .filter(([jid, chat]) => members.has(jid) && chat.messages.length)
    .map(([jid, chat]) => {
      const messages = [...chat.messages].sort((a, b) => a.ts - b.ts)
      const last = messages.at(-1)
      return {
        jid,
        name: chat.name ?? null,
        messages,
        lastFrom: last.fromMe ? 'vendedor' : 'cliente',
        daysSilent: Math.floor((now / 1000 - last.ts) / 86400),
      }
    })
}

/** [{ name, count }] de cada lista/etiqueta sincronizada. */
export function listCounts(store) {
  return Object.entries(store.labels).map(([id, name]) => ({
    name,
    count: store.members[id]?.length ?? 0,
  }))
}
