import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { showEnvArg, tool, type Tool } from './define.js';

// Everything the dedicated tools do not cover: look an endpoint up in the index of
// Arcane's OpenAPI document, then call it.

interface Operation {
  method: string;
  path: string;
  summary: string;
  tags: string[];
  query?: string[];
  body?: { type: string; fields: string[] };
}

let operations: Operation[] | undefined;
function loadOperations(): Operation[] {
  operations ??= JSON.parse(readFileSync(new URL('../../spec/operations.json', import.meta.url), 'utf8')) as Operation[];
  return operations;
}

export const apiTools: Tool[] = [
  tool({
    name: 'arcane_api_search',
    title: 'Search the Arcane API',
    description:
      'Search the Arcane REST API (from its OpenAPI document) for endpoints the other tools do not cover, such as registries, templates, webhooks, settings, users, swarm or vulnerability scans. ' +
      'Returns method, path, query parameters and body fields. Call the endpoint with arcane_api_request.',
    kind: 'read',
    input: {
      query: z.string().describe('Words to look for in the path, summary or tag, for example "registries" or "webhook".'),
      limit: z.number().int().min(1).max(100).default(25),
    },
    run: async (_ctx, args) => {
      const words = args.query.toLowerCase().split(/\s+/).filter(Boolean);
      const matches = loadOperations().filter((operation) => {
        const text = `${operation.method} ${operation.path} ${operation.summary} ${operation.tags.join(' ')}`.toLowerCase();
        return words.every((word) => text.includes(word));
      });
      return { total: matches.length, operations: matches.slice(0, args.limit) };
    },
  }),
  tool({
    name: 'arcane_api_request',
    title: 'Call the Arcane API',
    description:
      'Send a request to any Arcane REST API endpoint. Find the path, query parameters and body fields with arcane_api_search first. ' +
      'Paths are relative to /api; environment-scoped paths start with /agents/{id}, where the local environment has id "0".',
    kind: 'destructive',
    input: {
      method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']),
      path: z.string().regex(/^\//, 'The path must start with "/".').describe('Path below /api, for example "/agents/0/registries".'),
      query: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional().describe('Query parameters.'),
      body: z.unknown().optional().describe('JSON request body.'),
      ...showEnvArg,
    },
    run: (ctx, args) => ctx.client.request(args.method, args.path, { query: args.query, body: args.body }),
  }),
];
