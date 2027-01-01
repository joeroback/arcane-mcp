// Builds spec/operations.json, a small index of the Arcane API, from the OpenAPI document.
// The generic tools (arcane_api_search, arcane_api_request) use it to find endpoints.
import { readFileSync, writeFileSync } from 'node:fs';

const spec = JSON.parse(readFileSync(new URL('../spec/arcane-openapi-v3.6.0.json', import.meta.url), 'utf8'));
const schemas = spec.components?.schemas ?? {};

function bodyFields(operation) {
  const content = operation.requestBody?.content ?? {};
  const type = Object.keys(content)[0];
  if (!type) return undefined;
  let schema = content[type].schema ?? {};
  if (schema.items) schema = schema.items;
  if (schema.$ref) schema = schemas[schema.$ref.split('/').pop()] ?? {};
  const fields = Object.entries(schema.properties ?? {})
    .filter(([name, field]) => name !== '$schema' && !field.readOnly)
    .map(([name]) => name);
  return { type, fields };
}

const operations = [];
for (const [path, methods] of Object.entries(spec.paths)) {
  for (const [method, operation] of Object.entries(methods)) {
    if (!['get', 'post', 'put', 'patch', 'delete'].includes(method)) continue;
    const query = (operation.parameters ?? []).filter((p) => p.in === 'query').map((p) => p.name);
    const body = bodyFields(operation);
    operations.push({
      method: method.toUpperCase(),
      path,
      summary: operation.summary ?? operation.operationId ?? '',
      tags: operation.tags ?? [],
      ...(query.length ? { query } : {}),
      ...(body ? { body } : {}),
    });
  }
}

writeFileSync(new URL('../spec/operations.json', import.meta.url), JSON.stringify(operations));
console.error(`spec/operations.json: ${operations.length} operations`);
