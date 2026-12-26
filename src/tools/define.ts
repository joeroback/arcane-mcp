import { z } from 'zod';
import type { ArcaneClient, Query } from '../client.js';
import type { Answer } from '../types.js';

export interface Context {
  client: ArcaneClient;
  /** The environment used when a tool call names none. */
  defaultEnvironment: string;
}

/**
 * read: changes nothing. write: only adds, or changes what the caller names.
 * destructive: can remove or interrupt something, with any of its arguments.
 */
export type Kind = 'read' | 'write' | 'destructive';

export interface Tool {
  name: string;
  title: string;
  description: string;
  kind: Kind;
  input: z.ZodRawShape;
  // The arguments were checked against the input schema; tool() ties the two types together.
  run(ctx: Context, args: any): Promise<unknown>;
}

export function tool<S extends z.ZodRawShape>(definition: {
  name: string;
  title: string;
  description: string;
  kind: Kind;
  input: S;
  run(ctx: Context, args: z.infer<z.ZodObject<S>>): Promise<unknown>;
}): Tool {
  return definition;
}

/** Argument shared by every tool that works inside one Arcane environment. */
export const environmentArg = {
  environment_id: z.string().optional().describe('Arcane environment id (see environment_list). Defaults to ARCANE_ENVIRONMENT_ID, or "0", the local environment.'),
};

/** Paging and search arguments shared by the list tools. */
export const listArgs = {
  search: z.string().optional().describe('Only rows matching this text.'),
  limit: z.number().int().min(1).max(200).default(20).describe('Rows per page (default 20).'),
  offset: z.number().int().min(0).default(0).describe('Rows to skip (default 0).'),
  sort: z.string().optional().describe('Field to sort by, as Arcane names it (for example "name" or "createdAt").'),
  order: z.enum(['asc', 'desc']).optional().describe('Sort direction.'),
};

export function listQuery(args: { search?: string; limit: number; offset: number; sort?: string; order?: string }): Query {
  return { search: args.search, limit: args.limit, start: args.offset, sort: args.sort, order: args.order };
}

/** One path segment, percent-encoded. */
export function seg(value: string): string {
  return encodeURIComponent(value);
}

/** The path prefix of the environment a call addresses. */
export function env(ctx: Context, args: { environment_id?: string }): string {
  return `/agents/${seg(args.environment_id ?? ctx.defaultEnvironment)}`;
}

/** Copies the given fields into a request body under Arcane's names, leaving out what was not given. */
export function body(fields: Record<string, unknown>, extra?: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...(extra ?? {}) };
  for (const [name, value] of Object.entries(fields)) {
    if (value !== undefined) out[name] = value;
  }
  return out;
}

/** Argument of the tools that can return env file content. */
export const showEnvArg = {
  show_env_values: z
    .boolean()
    .default(false)
    .describe('Return every value as it is. By default the values of variables named like a credential (KEY, TOKEN, SECRET, PASSWORD, AUTH, ...) and passwords inside URLs are shown as ********.'),
};

/** Argument of the list tools: the short row by default, Arcane's whole answer on request. */
export const verboseArg = {
  verbose: z.boolean().default(false).describe('Return Arcane\'s full rows instead of the short summary.'),
};

/** Replaces the rows of a list answer by short ones, unless the caller asked for everything. */
export function compact<T extends object>(response: unknown, verbose: boolean, pick: (row: Partial<T>) => Record<string, unknown>): unknown {
  if (verbose || !response || typeof response !== 'object') return response;
  const answer = response as Answer<unknown>;
  if (!Array.isArray(answer.data)) return response;
  const rows = answer.data.map((row: Partial<T> | null) => Object.fromEntries(Object.entries(pick(row ?? {})).filter(([, value]) => value !== undefined && value !== null && value !== '')));
  return { ...answer, data: rows };
}

/** What to try when Arcane cannot take a project down. */
export const PROJECT_DELETE_HINT =
  'If the compose file has required variables (${NAME:?message}) without a value, Arcane cannot take the project down: give them any value with project_update (env_content) first.';

export const extraArg = {
  extra: z
    .record(z.string(), z.unknown())
    .optional()
    .describe('Further fields for the request body under Arcane\'s own camelCase names. Find them with arcane_api_search.'),
};
