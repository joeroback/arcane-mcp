import { createServer as createHttpServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { allTools, createServer } from '../src/server.js';

// A stand-in for Arcane: records every request and answers from a table.
interface Seen {
  method: string;
  url: string;
  key: string | undefined;
  contentType: string;
  body: string;
}
const seen: Seen[] = [];
const replies = new Map<string, { status?: number; type?: string; body: string }>();
let http: Server;
let baseUrl: string;

function readBody(request: IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
  });
}

beforeAll(async () => {
  http = createHttpServer(async (request, response) => {
    const body = await readBody(request);
    seen.push({ method: request.method ?? '', url: request.url ?? '', key: request.headers['x-api-key'] as string | undefined, contentType: request.headers['content-type'] ?? '', body });
    const reply = replies.get(`${request.method} ${(request.url ?? '').split('?')[0]}`) ?? { body: JSON.stringify({ success: true, data: {} }) };
    response.writeHead(reply.status ?? 200, { 'content-type': reply.type ?? 'application/json' });
    response.end(reply.body);
  });
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((resolve) => http.close(() => resolve())));
beforeEach(() => {
  seen.length = 0;
  replies.clear();
});

async function connect(options: { readOnly?: boolean } = {}): Promise<Client> {
  const server = createServer({ url: baseUrl, apiKey: 'test-key', ...options });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  const client = new Client({ name: 'test', version: '0' });
  await client.connect(clientSide);
  return client;
}

async function call(client: Client, name: string, args: Record<string, unknown> = {}): Promise<{ text: string; isError: boolean }> {
  const result = (await client.callTool({ name, arguments: args })) as { content: { text: string }[]; isError?: boolean };
  return { text: result.content[0]?.text ?? '', isError: result.isError === true };
}

describe('tool catalog', () => {
  it('has unique names and offers every tool with a schema and annotations', async () => {
    const client = await connect();
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name).sort()).toEqual(allTools.map((tool) => tool.name).sort());
    expect(new Set(tools.map((tool) => tool.name)).size).toBe(tools.length);
    for (const tool of tools) {
      expect(tool.description, tool.name).toBeTruthy();
      expect(tool.inputSchema.type, tool.name).toBe('object');
    }
    expect(tools.find((tool) => tool.name === 'git_sync_list')?.annotations?.readOnlyHint).toBe(true);
    expect(tools.find((tool) => tool.name === 'git_sync_delete')?.annotations?.destructiveHint).toBe(true);
  });

  it('offers only reading tools in read-only mode', async () => {
    const client = await connect({ readOnly: true });
    const { tools } = await client.listTools();
    expect(tools.length).toBeGreaterThan(10);
    expect(tools.every((tool) => tool.annotations?.readOnlyHint === true)).toBe(true);
    expect(tools.some((tool) => tool.name === 'arcane_api_request')).toBe(false);
  });
});

describe('requests', () => {
  it('lists git repositories with the API key and paging', async () => {
    replies.set('GET /api/gitops/repositories', { body: JSON.stringify({ $schema: 'x', success: true, data: [{ id: 'r1', name: 'infra' }], pagination: { totalItems: 1 } }) });
    const client = await connect();
    const result = await call(client, 'git_repository_list', { search: 'inf', limit: 5 });
    expect(seen).toEqual([{ method: 'GET', url: '/api/gitops/repositories?search=inf&limit=5&start=0', key: 'test-key', contentType: '', body: '' }]);
    expect(JSON.parse(result.text)).toEqual({ success: true, data: [{ id: 'r1', name: 'infra' }], pagination: { totalItems: 1 } });
  });

  it('creates a git repository with Arcane field names', async () => {
    const client = await connect();
    await call(client, 'git_repository_create', { name: 'infra', url: 'https://github.com/acme/infra.git', auth_type: 'http', username: 'bot', token: 't0ken' });
    expect(seen[0]).toMatchObject({ method: 'POST', url: '/api/gitops/repositories', contentType: 'application/json' });
    expect(JSON.parse(seen[0]!.body)).toEqual({ name: 'infra', url: 'https://github.com/acme/infra.git', authType: 'http', username: 'bot', token: 't0ken' });
  });

  it('creates, runs and deletes a git sync in the chosen environment', async () => {
    const client = await connect();
    await call(client, 'git_sync_create', { name: 'web', repository_id: 'r1', branch: 'main', compose_path: 'web/compose.yaml', auto_sync: true, sync_interval: 15, extra: { preDeployTimeoutSec: 60 } });
    await call(client, 'git_sync_run', { sync_id: 's 1', environment_id: 'edge' });
    await call(client, 'git_sync_delete', { sync_id: 's1', remove_project: true });
    expect(seen.map((request) => `${request.method} ${request.url}`)).toEqual([
      'POST /api/agents/0/gitops/syncs',
      'POST /api/agents/edge/gitops/syncs/s%201?action=sync',
      'DELETE /api/agents/0/gitops/syncs/s1?removeStack=true',
    ]);
    expect(JSON.parse(seen[0]!.body)).toEqual({ preDeployTimeoutSec: 60, name: 'web', repositoryId: 'r1', branch: 'main', composePath: 'web/compose.yaml', autoSync: true, syncInterval: 15 });
  });

  it('creates a project as a multipart form', async () => {
    const client = await connect();
    await call(client, 'project_create', { name: 'web', compose_content: 'services: {}\n', env_content: 'A=1\n' });
    expect(seen[0]).toMatchObject({ method: 'POST', url: '/api/agents/0/projects' });
    expect(seen[0]!.contentType).toContain('multipart/form-data');
    expect(seen[0]!.body).toContain('name="project"');
    expect(seen[0]!.body).toContain('"composeContent":"services: {}\\n"');
    expect(seen[0]!.body).toContain('name="manifest"');
  });

  it('returns the lines of a progress stream and the tail of container logs', async () => {
    replies.set('POST /api/agents/0/projects/p1/deploy', { type: 'application/x-ndjson', body: '{"status":"pulling"}\n{"status":"done"}\n' });
    replies.set('GET /api/agents/0/containers/c1/logs/download', { type: 'application/octet-stream', body: 'one\ntwo\nthree' });
    const client = await connect();
    expect(JSON.parse((await call(client, 'project_deploy', { project_id: 'p1', action: 'redeploy' })).text)).toEqual([{ status: 'pulling' }, { status: 'done' }]);
    expect(seen[0]!.url).toBe('/api/agents/0/projects/p1/deploy?action=redeploy');
    expect((await call(client, 'container_logs', { container_id: 'c1', tail: 2 })).text).toBe('two\nthree');
  });

  it('reports an error of Arcane as a tool error with its message', async () => {
    replies.set('GET /api/gitops/repositories/nope', { status: 404, body: JSON.stringify({ title: 'Not Found', status: 404, detail: 'repository not found' }) });
    const client = await connect();
    const result = await call(client, 'git_repository_get', { repository_id: 'nope' });
    expect(result.isError).toBe(true);
    expect(result.text).toBe('Arcane answered 404 Not Found: repository not found');
  });

  it('refuses arguments of the wrong type before anything is sent', async () => {
    const client = await connect();
    const result = await call(client, 'git_sync_run', { sync_id: 5 });
    expect(result.isError).toBe(true);
    expect(seen).toEqual([]);
  });

  it('finds endpoints in the API index and calls any of them', async () => {
    const client = await connect();
    const found = JSON.parse((await call(client, 'arcane_api_search', { query: 'registries' })).text) as { total: number; operations: { path: string }[] };
    expect(found.total).toBeGreaterThan(0);
    expect(found.operations.every((operation) => operation.path.includes('registries'))).toBe(true);
    await call(client, 'arcane_api_request', { method: 'POST', path: '/agents/0/registries', query: { dry: true }, body: { url: 'ghcr.io' } });
    expect(seen[0]).toMatchObject({ method: 'POST', url: '/api/agents/0/registries?dry=true', body: '{"url":"ghcr.io"}' });
  });
});

describe('the built server over stdio', () => {
  it('starts with the API key from the environment, as an MCP client config provides it', async () => {
    const transport = new StdioClientTransport({ command: process.execPath, args: ['dist/index.js'], env: { ARCANE_URL: baseUrl, ARCANE_API_KEY: 'from-env', PATH: process.env.PATH ?? '' } });
    const client = new Client({ name: 'test', version: '0' });
    await client.connect(transport);
    expect((await client.listTools()).tools.length).toBe(allTools.length);
    await call(client, 'arcane_version');
    expect(seen[0]).toMatchObject({ method: 'GET', url: '/api/app/version', key: 'from-env' });
    await client.close();
  });
});
