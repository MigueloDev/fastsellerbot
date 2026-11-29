import PDFDocument from 'pdfkit'
import { saleReceiptModel } from './saleReceiptModel.js'

const MARGIN = 46

/**
 * PDF de una página (si cabe) para entregarle al cliente.
 * @param {object} sale venta serializada
 * @param {Date|string|number} [now]
 * @returns {Promise<Buffer>}
 */
export function renderSaleReceipt(sale, now) {
  const m = saleReceiptModel(sale, now)
  const doc = new PDFDocument({
    size: 'LETTER',
    margin: MARGIN,
    info: { Title: m.title, Author: m.company.name },
  })
  const chunks = []
  doc.on('data', (c) => chunks.push(c))
  const done = new Promise((resolve, reject) => {
    doc.on('end', () => resolve(Buffer.concat(chunks)))
    doc.on('error', reject)
  })
  const width = doc.page.width - MARGIN * 2

  doc.font('Helvetica-Bold').fontSize(13).text(m.company.name, { align: 'center' })
  doc.font('Helvetica').fontSize(8.5).text(`RIF: ${m.company.rif}`, { align: 'center' })
  doc.text(m.company.address, { align: 'center', width })
  doc.moveDown(0.5)
  doc.font('Helvetica-Bold').fontSize(14).text(m.title, { align: 'center' })
  doc.font('Helvetica').fontSize(9).text(
    [m.code ? `N° ${m.code}` : null, m.date].filter(Boolean).join('   ·   '),
    { align: 'center' },
  )
  doc.moveDown(0.4)
  const y = doc.y
  doc.moveTo(MARGIN, y).lineTo(MARGIN + width, y).strokeColor('#d4d4d4').stroke().strokeColor('black')
  doc.moveDown(0.45)

  field(doc, 'Cliente', m.customerName || '—')
  field(doc, 'Teléfono', m.customerPhone || '—')
  doc.moveDown(0.45)

  section(doc, 'Detalle')
  const itemCols = [0.46, 0.12, 0.21, 0.21].map((f) => Math.round(f * width))
  drawRow(doc, itemCols, ['Producto', 'Cant.', 'Precio', 'Subtotal'], { bold: true, fill: '#f3f4f6' })
  for (const it of m.items) drawRow(doc, itemCols, [it.product, it.qty, it.unitPrice, it.subtotal])
  doc.moveDown(0.3)
  doc.font('Helvetica-Bold').fontSize(10).text(`Total: ${m.total}`, MARGIN, doc.y, { align: 'right', width })

  doc.moveDown(0.55)
  section(doc, 'Pagos')
  const payCols = [0.28, 0.36, 0.36].map((f) => Math.round(f * width))
  drawRow(doc, payCols, ['Fecha', 'Método', 'Monto'], { bold: true, fill: '#f3f4f6' })
  if (m.payments.length === 0) drawRow(doc, payCols, ['—', 'Sin pagos', '—'])
  else for (const p of m.payments) drawRow(doc, payCols, [p.date, p.method, p.amount])
  doc.moveDown(0.3)
  doc.font('Helvetica').fontSize(9.5).text(`Pagado: ${m.paid}`, MARGIN, doc.y, { width })
  doc.font('Helvetica-Bold').text(`Saldo pendiente: ${m.balance}`, MARGIN, doc.y, { width })

  if (m.schedule) {
    doc.moveDown(0.55)
    section(doc, 'Cronograma de cuotas')
    const cols = [0.22, 0.2, 0.18, 0.18, 0.22].map((f) => Math.round(f * width))
    drawRow(doc, cols, m.schedule.header, { bold: true, fill: '#f3f4f6' })
    for (const row of m.schedule.rows) drawRow(doc, cols, row)
    doc.moveDown(0.3)
    doc.font('Helvetica').fontSize(8).text(m.schedule.note, MARGIN, doc.y, { width })
  }

  doc.end()
  return done
}

function section(doc, title) {
  doc.x = MARGIN
  doc.font('Helvetica-Bold').fontSize(10).text(title, MARGIN, doc.y, { width: doc.page.width - MARGIN * 2 })
  doc.moveDown(0.25)
}

function field(doc, label, value) {
  doc.x = MARGIN
  doc.font('Helvetica-Bold').fontSize(9).text(`${label}: `, { continued: true })
    .font('Helvetica').text(value || '—')
}

function drawRow(doc, cols, cells, { bold = false, fill = null } = {}) {
  const pad = 3
  doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(8)
  const h = Math.max(...cells.map((t, i) => doc.heightOfString(String(t ?? ' '), { width: cols[i] - pad * 2 }))) + pad * 2
  if (doc.y + h > doc.page.height - MARGIN) doc.addPage()
  const y = doc.y
  let x = MARGIN
  cells.forEach((text, i) => {
    if (fill) doc.save().rect(x, y, cols[i], h).fill(fill).restore()
    doc.rect(x, y, cols[i], h).stroke()
    doc.fillColor('black').text(String(text ?? ''), x + pad, y + pad, { width: cols[i] - pad * 2 })
    x += cols[i]
  })
  doc.x = MARGIN
  doc.y = y + h
}
