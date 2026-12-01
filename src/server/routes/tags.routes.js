import * as tags from '../controllers/tags.controller.js'

const writeProps = {
  name: { type: 'string', minLength: 1, maxLength: 40 },
  color: { type: ['string', 'null'] },
}

export default async function tagsRoutes(app) {
  app.get('/tags', {
    schema: {
      querystring: {
        type: 'object',
        properties: { all: { type: 'string' } },
      },
    },
  }, tags.list)

  app.post('/tags', {
    schema: {
      body: {
        type: 'object',
        required: ['name'],
        additionalProperties: false,
        properties: writeProps,
      },
    },
  }, tags.create)

  app.patch('/tags/:id', {
    schema: {
      body: {
        type: 'object',
        additionalProperties: false,
        properties: { ...writeProps, active: { type: 'boolean' } },
      },
    },
  }, tags.patch)

  app.delete('/tags/:id', tags.remove)
}
