// Servicio LOCAL de reactivación de leads por Baileys (en prod Baileys sigue apagado).
//
//   node scripts/leads/index.js wa                          vincula/sincroniza, guarda en BD, envía aprobados y registra respuestas
//   node scripts/leads/index.js analyze [--list X] [--limit N]   puntúa leads de la lista X y escribe data/drafts.json
//   node scripts/leads/index.js db-import [--reset-db]      sube data/chats.json a DATABASE_URL (opcional: limpia antes)
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import readline from 'node:readline/promises'
import makeWASocket, {
  Browsers,
  DisconnectReason,
  fetchLatestBaileysVersion,
  useMultiFileAuthState,
  normalizeMessageContent,
  isPnUser,
  isLidUser,
  toNumber,
} from '@whiskeysockets/baileys'
import qrcode from 'qrcode-terminal'
import { silentLogger } from '../../src/baileys/connection.js'
import { setCurrentSock } from '../../src/baileys/status.js'
import { deliver } from '../../src/queue/worker.js'
import { retry } from '../../src/lib/retry.js'
import { prisma } from '../../src/db/client.js'
import { importChat } from '../../src/db/conversations.js'
import { scoreLead } from '../../src/ai/leadScore.js'
import { selectLeads, listCounts } from './select.js'

const DIR = path.dirname(fileURLToPath(import.meta.url))
const AUTH_DIR = path.join(DIR, '.auth')
const DATA_DIR = path.join(DIR, 'data')
const CHATS_FILE = path.join(DATA_DIR, 'chats.json')
const DRAFTS_FILE = path.join(DATA_DIR, 'drafts.json')

const MAX_PER_RUN = 25
const GAP_MIN_MS = 60_000
const GAP_MAX_MS = 180_000
const SEND_AFTER_OPEN_MS = 30_000 // deja asentar la sync inicial antes de enviar
const GROQ_GAP_MS = 2_000

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch (err) {
    if (err.code === 'ENOENT') return fallback
    throw err // JSON corrupto: no pisarlo
  }
}

function writeJson(file, value) {
  fs.mkdirSync(DATA_DIR, { recursive: true })
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(value, null, 2))
  fs.renameSync(`${file}.tmp`, file)
}

function dbHost() {
  try {
    return new URL(process.env.DATABASE_URL).host
  } catch {
    return 'DATABASE_URL'
  }
}

// ── wa ──────────────────────────────────────────────────────────────────────

let store
let dirty = false
let dbTail = Promise.resolve()
let sendStarted = false
const pendingSends = new Map() // jid → texto enviado, para marcarlo como 'reactivacion'

const isUser = (jid) => isPnUser(jid) || isLidUser(jid)
const chatOf = (jid) => (store.chats[jid] ??= { name: null, messages: [] })

function alias(a, b) {
  if (!a || !b || a === b || store.aliases[a] === b) return
  store.aliases[a] = b
  store.aliases[b] = a
  dirty = true
}

function textOf(msg) {
  const m = normalizeMessageContent(msg.message)
  return m?.conversation || m?.extendedTextMessage?.text || m?.imageMessage?.caption || m?.videoMessage?.caption || null
}

/** Guarda mensajes de texto de chats individuales en el store; devuelve los nuevos por jid. */
function record(waMessages) {
  const fresh = new Map()
  for (const msg of waMessages) {
    const jid = msg.key?.remoteJid
    if (!isUser(jid)) continue
    alias(jid, msg.key.remoteJidAlt)
    const text = textOf(msg)
    if (!text) continue

    const chat = chatOf(jid)
    if (!msg.key.fromMe && msg.pushName) chat.name ??= msg.pushName
    // ponytail: búsqueda lineal por id; alcanza para cientos de mensajes por chat
    if (chat.messages.some((m) => m.id === msg.key.id)) continue

    const m = { id: msg.key.id, fromMe: !!msg.key.fromMe, text, ts: toNumber(msg.messageTimestamp) }
    chat.messages.push(m)
    dirty = true
    if (!fresh.has(jid)) fresh.set(jid, [])
    fresh.get(jid).push(m)
  }
  return fresh
}

/** Escribe en BD en serie; si falla, chats.json lo conserva y `db-import` lo recupera. */
function persist(fresh) {
  for (const [jid, messages] of fresh) {
    dbTail = dbTail
      .then(() => importChat({ jid, name: store.chats[jid].name, messages }))
      .catch((err) => console.error('❌ BD', jid, err.message))
  }
}

function printLists() {
  const lists = listCounts(store)
  if (!lists.length) return console.log('🏷️  Aún no llegan listas/etiquetas')
  console.log('🏷️  Listas sincronizadas:')
  console.table(lists)
}

function flush() {
  if (!dirty) return
  writeJson(CHATS_FILE, store)
  dirty = false
}

async function sendApproved() {
  const queue = readJson(DRAFTS_FILE, [])
    .filter((d) => d.approved === true && !d.sentAt && d.draft?.trim())
    .slice(0, MAX_PER_RUN)
  if (!queue.length) return console.log('📭 Sin borradores aprobados pendientes')

  console.log(`📤 Enviando ${queue.length} reactivaciones (máx ${MAX_PER_RUN} por corrida)…`)
  for (const [i, d] of queue.entries()) {
    if (i > 0) await sleep(GAP_MIN_MS + Math.random() * (GAP_MAX_MS - GAP_MIN_MS))
    const text = d.draft.trim()
    pendingSends.set(d.jid, text)
    try {
      await retry(() => deliver({ jid: d.jid, text, type: 'reactivacion' }))
    } catch (err) {
      pendingSends.delete(d.jid)
      console.error(`❌ Falló el envío a ${d.name ?? d.jid}: ${err.message}. Detengo la cola.`)
      return
    }
    // Releer: respeta ediciones hechas a drafts.json mientras la cola corre.
    const drafts = readJson(DRAFTS_FILE, [])
    const sent = drafts.find((x) => x.jid === d.jid)
    if (sent) sent.sentAt = new Date().toISOString()
    writeJson(DRAFTS_FILE, drafts)
    console.log(`✅ ${i + 1}/${queue.length} ${d.name ?? d.jid}`)
  }
}

async function connect() {
  const { state, saveCreds } = await useMultiFileAuthState(AUTH_DIR)
  const { version } = await fetchLatestBaileysVersion()

  const sock = makeWASocket({
    version,
    auth: state,
    browser: Browsers.macOS('Desktop'), // requerido para recibir historial completo
    syncFullHistory: true,
    markOnlineOnConnect: false,
    connectTimeoutMs: 60000,
    logger: silentLogger,
  })
  sock.ev.on('creds.update', saveCreds)
  setCurrentSock(sock)

  sock.ev.on('connection.update', ({ connection, lastDisconnect, qr }) => {
    if (qr) {
      console.log('📱 WhatsApp > Dispositivos vinculados > Vincular dispositivo')
      qrcode.generate(qr, { small: true })
    }
    if (connection === 'open') {
      console.log('✅ Conectado como', sock.user?.id)
      if (!sendStarted) {
        sendStarted = true
        setTimeout(() => sendApproved().catch((err) => console.error('❌ Cola:', err)), SEND_AFTER_OPEN_MS)
      }
    }
    if (connection === 'close') {
      const code = lastDisconnect?.error?.output?.statusCode
      if (code === DisconnectReason.loggedOut) {
        console.error('🚪 Sesión cerrada desde el teléfono. Borra scripts/leads/.auth y vuelve a vincular.')
        return shutdown(1)
      }
      console.log(`🔌 Conexión cerrada (${code}), reconectando en 5s…`)
      setTimeout(() => connect().catch((err) => { console.error(err); shutdown(1) }), 5000)
    }
  })

  sock.ev.on('messaging-history.set', ({ chats, contacts, messages, lidPnMappings, progress }) => {
    for (const c of chats) {
      if (!isUser(c.id)) continue
      alias(c.id, c.pnJid)
      alias(c.id, c.lidJid)
      if (c.name) chatOf(c.id).name = c.name
    }
    for (const ct of contacts) {
      const name = ct.name || ct.notify
      if (isUser(ct.id) && name) chatOf(ct.id).name = name
    }
    for (const { lid, pn } of lidPnMappings ?? []) alias(lid, pn)
    persist(record(messages))
    console.log(`📚 Historial: ${chats.length} chats, ${messages.length} mensajes (${progress ?? '?'}%)`)
  })

  sock.ev.on('messaging-history.status', ({ status }) => {
    if (status === 'complete') printLists()
  })

  sock.ev.on('labels.edit', (label) => {
    if (label.deleted) delete store.labels[label.id]
    else store.labels[label.id] = label.name
    dirty = true
  })

  sock.ev.on('labels.association', ({ association, type }) => {
    if (association.type !== 'label_jid') return
    const members = new Set(store.members[association.labelId] ?? [])
    if (type === 'add') members.add(association.chatId)
    else members.delete(association.chatId)
    store.members[association.labelId] = [...members]
    dirty = true
  })

  sock.ev.on('messages.upsert', ({ messages, type }) => {
    const fresh = record(messages)
    for (const [jid, list] of fresh) {
      for (const m of list) {
        if (m.fromMe && pendingSends.get(jid) === m.text) {
          m.agentName = 'reactivacion'
          pendingSends.delete(jid)
        }
        // Solo registrar: la vendedora responde desde su teléfono.
        if (type === 'notify' && !m.fromMe) console.log(`📩 ${store.chats[jid].name ?? jid}: ${m.text}`)
      }
    }
    persist(fresh)
  })
}

async function shutdown(code = 0) {
  flush()
  await dbTail
  printLists()
  await prisma.$disconnect()
  process.exit(code)
}

async function wa() {
  store = readJson(CHATS_FILE, { labels: {}, members: {}, aliases: {}, chats: {} })
  console.log(`💾 Guardando conversaciones en ${dbHost()}`)
  setInterval(flush, 3000)
  process.on('SIGINT', () => shutdown(0))
  process.on('SIGTERM', () => shutdown(0))
  await connect()
}

// ── analyze ─────────────────────────────────────────────────────────────────

async function analyze(listName, limit) {
  const data = readJson(CHATS_FILE, null)
  if (!data) throw new Error('No existe data/chats.json: corre `wa` primero')
  if (!listName) {
    console.table(listCounts(data))
    return console.log('Usa: analyze --list "<nombre>"')
  }

  const drafts = readJson(DRAFTS_FILE, [])
  const done = new Set(drafts.map((d) => d.jid)) // no pisa borradores existentes
  const leads = selectLeads(data, listName).filter((l) => !done.has(l.jid)).slice(0, limit)
  console.log(`🧠 Analizando ${leads.length} leads nuevos de "${listName}"…`)

  for (const [i, lead] of leads.entries()) {
    if (i > 0) await sleep(GROQ_GAP_MS)
    try {
      const result = await scoreLead(lead)
      drafts.push({ jid: lead.jid, name: lead.name, daysSilent: lead.daysSilent, lastFrom: lead.lastFrom, ...result, approved: false })
      drafts.sort((a, b) => b.score - a.score)
      writeJson(DRAFTS_FILE, drafts) // en cada paso: un corte no pierde lo ya analizado
      console.log(`  ${result.stage.padEnd(10)} ${String(result.score).padStart(3)}  ${lead.name ?? lead.jid}`)
    } catch (err) {
      console.error(`  ❌ ${lead.name ?? lead.jid}: ${err.message}`)
    }
  }
  console.log(`📝 Revisa ${path.relative(process.cwd(), DRAFTS_FILE)} y marca approved: true en los que quieras enviar`)
}

// ── db-import ───────────────────────────────────────────────────────────────

async function dbImport(reset) {
  const data = readJson(CHATS_FILE, null)
  if (!data) throw new Error('No existe data/chats.json: corre `wa` primero')

  if (reset) {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout })
    const answer = await rl.question(`⚠️  Se borrarán TODOS los mensajes, conversaciones y contactos de ${dbHost()}. Escribe BORRAR: `)
    rl.close()
    if (answer.trim() !== 'BORRAR') return console.log('Cancelado')
    await prisma.$transaction([prisma.message.deleteMany(), prisma.conversation.deleteMany(), prisma.contact.deleteMany()])
    console.log('🗑️  Conversaciones, mensajes y contactos borrados')
  }

  let chats = 0
  let inserted = 0
  for (const [jid, chat] of Object.entries(data.chats)) {
    if (!chat.messages.length) continue
    inserted += await importChat({ jid, name: chat.name, messages: chat.messages })
    chats++
  }
  console.log(`💾 ${chats} chats, ${inserted} mensajes nuevos en ${dbHost()}`)
}

// ── CLI ─────────────────────────────────────────────────────────────────────

const { positionals: [cmd], values } = parseArgs({
  allowPositionals: true,
  options: {
    list: { type: 'string' },
    limit: { type: 'string' },
    'reset-db': { type: 'boolean' },
  },
})

if (cmd === 'wa') {
  await wa()
} else if (cmd === 'analyze' || cmd === 'db-import') {
  try {
    if (cmd === 'analyze') await analyze(values.list, values.limit ? Number(values.limit) : undefined)
    else await dbImport(values['reset-db'])
  } finally {
    await prisma.$disconnect()
  }
} else {
  console.log('Uso: node scripts/leads/index.js <wa | analyze [--list X] [--limit N] | db-import [--reset-db]>')
  process.exitCode = 1
}
