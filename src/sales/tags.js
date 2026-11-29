const HEX = /^#[0-9A-Fa-f]{6}$/
const MAX_NAME = 40

/**
 * @param {unknown} name
 * @returns {{ name: string, nameKey: string } | { error: string }}
 */
export function parseTagName(name) {
  if (typeof name !== 'string') return { error: 'El nombre es requerido' }
  const trimmed = name.trim().replace(/\s+/g, ' ')
  if (!trimmed) return { error: 'El nombre es requerido' }
  if (trimmed.length > MAX_NAME) return { error: 'El nombre no puede pasar de 40 caracteres' }
  return { name: trimmed, nameKey: trimmed.toLowerCase() }
}

/**
 * null o '' borran el color. undefined no debería llegar: el caller decide si lo manda.
 * @param {unknown} color
 * @returns {{ color: string | null } | { error: string }}
 */
export function parseTagColor(color) {
  if (color == null || color === '') return { color: null }
  if (typeof color !== 'string' || !HEX.test(color.trim())) {
    return { error: 'El color debe ser hexadecimal (#RRGGBB)' }
  }
  return { color: color.trim() }
}

/** CSV `a,b` → ids únicos, en orden. Vacío si no hay filtro. */
export function tagIdsFromCsv(csv) {
  if (typeof csv !== 'string' || !csv.trim()) return []
  return [...new Set(csv.split(',').map((v) => v.trim()).filter(Boolean))]
}

/** Where Prisma: la venta tiene cualquiera de los tags (OR). undefined = no filtrar. */
export function saleTagFilter(tagIds) {
  if (!tagIds?.length) return undefined
  return { some: { tagId: { in: tagIds } } }
}

/** Misma regla OR que `saleTagFilter`, para probarla sin Prisma. Sin filtro, no excluye. */
export function saleHasAnyTag(saleTagIds, filterIds) {
  if (!filterIds?.length) return true
  const set = new Set(filterIds)
  return saleTagIds.some((id) => set.has(id))
}

/**
 * @param {unknown} ids
 * @returns {{ tagIds: string[] } | { error: string }}
 */
export function normalizeTagIds(ids) {
  if (!Array.isArray(ids)) return { error: 'tagIds debe ser un arreglo' }
  const tagIds = []
  const seen = new Set()
  for (const id of ids) {
    if (typeof id !== 'string' || !id.trim()) return { error: 'tagId inválido' }
    const trimmed = id.trim()
    if (seen.has(trimmed)) continue
    seen.add(trimmed)
    tagIds.push(trimmed)
  }
  return { tagIds }
}

/**
 * PUT reemplaza: el resultado es `incoming`, no la unión con las actuales.
 * @param {string[]} currentIds
 * @param {unknown} incoming
 */
export function tagReplacePlan(currentIds, incoming) {
  const parsed = normalizeTagIds(incoming)
  if (parsed.error) return parsed
  const next = parsed.tagIds
  const nextSet = new Set(next)
  const cur = currentIds ?? []
  const curSet = new Set(cur)
  return {
    tagIds: next,
    remove: cur.filter((id) => !nextSet.has(id)),
    add: next.filter((id) => !curSet.has(id)),
  }
}
