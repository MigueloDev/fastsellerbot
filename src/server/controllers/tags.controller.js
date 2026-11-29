import {
  listTags,
  createTag,
  updateTag,
  deleteTag,
  TagError,
} from '../../db/tags.js'

function handleError(err, reply) {
  if (err instanceof TagError) {
    reply.status(err.status).send({ error: err.message })
    return true
  }
  return false
}

export async function list(request) {
  const all = request.query?.all === '1' || request.query?.all === 1
  const includeInactive = all && request.user?.role === 'ADMIN'
  return listTags({ includeInactive })
}

export async function create(request, reply) {
  try {
    reply.status(201).send(await createTag(request.body))
  } catch (err) {
    if (handleError(err, reply)) return
    throw err
  }
}

export async function patch(request, reply) {
  try {
    return await updateTag(request.params.id, request.body)
  } catch (err) {
    if (handleError(err, reply)) return
    throw err
  }
}

export async function remove(request, reply) {
  try {
    return await deleteTag(request.params.id)
  } catch (err) {
    if (handleError(err, reply)) return
    throw err
  }
}
