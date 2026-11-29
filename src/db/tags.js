import { prisma } from './client.js'
import { findSale, SaleError } from './sales.js'
import {
  parseTagColor,
  parseTagName,
  tagReplacePlan,
} from '../sales/tags.js'

export class TagError extends Error {
  /**
   * @param {number} status
   * @param {string} message
   */
  constructor(status, message) {
    super(message)
    this.name = 'TagError'
    this.status = status
  }
}

function serializeTag(tag) {
  return { id: tag.id, name: tag.name, color: tag.color ?? null, active: tag.active }
}

export async function listTags({ includeInactive = false } = {}) {
  const tags = await prisma.tag.findMany({
    where: includeInactive ? {} : { active: true },
    orderBy: { name: 'asc' },
  })
  return tags.map(serializeTag)
}

export async function createTag({ name, color }) {
  const parsedName = parseTagName(name)
  if (parsedName.error) throw new TagError(422, parsedName.error)
  const parsedColor = parseTagColor(color)
  if (parsedColor.error) throw new TagError(422, parsedColor.error)
  try {
    const tag = await prisma.tag.create({
      data: { name: parsedName.name, nameKey: parsedName.nameKey, color: parsedColor.color },
    })
    return serializeTag(tag)
  } catch (err) {
    if (err.code === 'P2002') throw new TagError(409, 'Ya existe una etiqueta con ese nombre')
    throw err
  }
}

export async function updateTag(id, { name, color, active } = {}) {
  const data = {}
  if (name !== undefined) {
    const parsed = parseTagName(name)
    if (parsed.error) throw new TagError(422, parsed.error)
    data.name = parsed.name
    data.nameKey = parsed.nameKey
  }
  if (color !== undefined) {
    const parsed = parseTagColor(color)
    if (parsed.error) throw new TagError(422, parsed.error)
    data.color = parsed.color
  }
  if (active !== undefined) {
    if (typeof active !== 'boolean') throw new TagError(422, 'active inválido')
    data.active = active
  }
  if (Object.keys(data).length === 0) {
    const tag = await prisma.tag.findUnique({ where: { id } })
    if (!tag) throw new TagError(404, 'Etiqueta no encontrada')
    return serializeTag(tag)
  }
  try {
    const tag = await prisma.tag.update({ where: { id }, data })
    return serializeTag(tag)
  } catch (err) {
    if (err.code === 'P2025') throw new TagError(404, 'Etiqueta no encontrada')
    if (err.code === 'P2002') throw new TagError(409, 'Ya existe una etiqueta con ese nombre')
    throw err
  }
}

/** En uso → active=false. Si nadie la usa, se borra. */
export async function deleteTag(id) {
  const tag = await prisma.tag.findUnique({ where: { id } })
  if (!tag) throw new TagError(404, 'Etiqueta no encontrada')
  const used = await prisma.saleTag.count({ where: { tagId: id } })
  if (used > 0) {
    const updated = await prisma.tag.update({ where: { id }, data: { active: false } })
    return serializeTag(updated)
  }
  try {
    await prisma.tag.delete({ where: { id } })
  } catch (err) {
    if (err.code === 'P2025') throw new TagError(404, 'Etiqueta no encontrada')
    throw err
  }
  return { id, deleted: true }
}

/**
 * Reemplaza las etiquetas de la venta. Ids nuevos tienen que existir y estar activos;
 * una inactiva que ya estaba puede quedarse si el body la incluye.
 * @param {string} saleId
 * @param {unknown} incoming
 */
export async function setSaleTags(saleId, incoming) {
  const sale = await prisma.sale.findUnique({ where: { id: saleId }, select: { id: true } })
  if (!sale) throw new SaleError(404, 'Venta no encontrada')
  const current = await prisma.saleTag.findMany({ where: { saleId }, select: { tagId: true } })
  const plan = tagReplacePlan(current.map((r) => r.tagId), incoming)
  if (plan.error) throw new SaleError(422, plan.error)
  if (plan.add.length) {
    const found = await prisma.tag.findMany({
      where: { id: { in: plan.add }, active: true },
      select: { id: true },
    })
    if (found.length !== plan.add.length) throw new SaleError(422, 'Etiqueta no encontrada o inactiva')
  }
  if (plan.remove.length || plan.add.length) {
    await prisma.$transaction(async (tx) => {
      if (plan.remove.length) {
        await tx.saleTag.deleteMany({ where: { saleId, tagId: { in: plan.remove } } })
      }
      if (plan.add.length) {
        await tx.saleTag.createMany({ data: plan.add.map((tagId) => ({ saleId, tagId })) })
      }
    })
  }
  return findSale(saleId)
}
