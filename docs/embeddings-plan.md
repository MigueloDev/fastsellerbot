# Plan embeddings — pendiente

## Cuándo implementar
Cuando el catálogo supere ~15 productos o cuando las respuestas
del bot empiecen a confundir productos entre sí.

## Stack decidido
- PostgreSQL + pgvector
- text-embedding-3-small (OpenAI) via Vercel AI SDK
- Búsqueda cosine similarity, top 3 productos relevantes por consulta

## Migración desde config/products.js
config/products.js se convierte en el seed de la DB.
Misma estructura de campos, mismo schema, solo cambia la fuente de datos.

## Productos actuales
- Teipe 3M #33
- Teipe 3M #22
