import { createServer as createHttpServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { isSecretName, maskComposeContent, maskEnvContent, maskText } from '../src/env.js';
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
    await call(client, 'git_sync_delete', { sync_id: 's1' });
    expect(seen.map((request) => `${request.method} ${request.url}`)).toEqual([
      'POST /api/agents/0/gitops/syncs',
      'POST /api/agents/edge/gitops/syncs/s%201?action=sync',
      'DELETE /api/agents/0/gitops/syncs/s1',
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

describe('feedback: env masking, default branch, compact lists, backup tools', () => {
  const ENV = 'API_TOKEN=abc123\nGF_SECURITY_ADMIN_PASSWORD=admin\nPORT=8080\n# note\nSESSION_COOKIE="x y"\nEMPTY_KEY=\n';
  const MASKED = 'API_TOKEN=********\nGF_SECURITY_ADMIN_PASSWORD=********\nPORT=8080\n# note\nSESSION_COOKIE=********\nEMPTY_KEY=\n';
  const sync = { id: 's1', name: 'web', mode: 'deploy', branch: 'main', envContent: ENV, preDeployEnv: 'DEPLOY_KEY=k\nMODE=fast', repository: { name: 'infra' }, drift: { status: 'in_sync' } };

  it('masks the values of credential-named variables in every answer, and shows them on request', async () => {
    replies.set('GET /api/agents/0/gitops/syncs/s1', { body: JSON.stringify({ success: true, data: sync }) });
    replies.set('PATCH /api/agents/0/gitops/syncs/s1', { body: JSON.stringify({ success: true, data: sync }) });
    replies.set('GET /api/agents/0/projects/p1', { body: JSON.stringify({ success: true, data: { id: 'p1', envContent: ENV } }) });
    const client = await connect();

    const masked = JSON.parse((await call(client, 'git_sync_get', { sync_id: 's1' })).text);
    expect(masked.data.envContent).toBe(MASKED);
    expect(masked.data.preDeployEnv).toBe('DEPLOY_KEY=********\nMODE=fast');
    expect(JSON.parse((await call(client, 'git_sync_update', { sync_id: 's1', auto_sync: true })).text).data.envContent).toBe(MASKED);
    expect(JSON.parse((await call(client, 'project_get', { project_id: 'p1' })).text).data.envContent).toBe(MASKED);
    expect(JSON.parse((await call(client, 'arcane_api_request', { method: 'GET', path: '/agents/0/gitops/syncs/s1' })).text).data.envContent).toBe(MASKED);

    expect(JSON.parse((await call(client, 'git_sync_get', { sync_id: 's1', show_env_values: true })).text).data.envContent).toBe(ENV);
    expect(JSON.parse((await call(client, 'project_get', { project_id: 'p1', show_env_values: true })).text).data.envContent).toBe(ENV);
    expect(JSON.parse((await call(client, 'arcane_api_request', { method: 'GET', path: '/agents/0/gitops/syncs/s1', show_env_values: true })).text).data.envContent).toBe(ENV);
  });

  it('never sends a masked value back to Arcane', async () => {
    const client = await connect();
    for (const [name, args] of [
      ['git_sync_update', { sync_id: 's1', env_content: MASKED }],
      ['git_sync_update', { sync_id: 's1', extra: { preDeployEnv: 'DEPLOY_KEY=********' } }],
      ['project_update', { project_id: 'p1', env_content: MASKED }],
      ['arcane_api_request', { method: 'PATCH', path: '/agents/0/gitops/syncs/s1', body: { envContent: MASKED } }],
    ] as const) {
      const result = await call(client, name, args);
      expect(result.isError, name).toBe(true);
      expect(result.text).toContain('masked value');
    }
    expect(seen).toEqual([]);
    // Real content goes through.
    await call(client, 'git_sync_update', { sync_id: 's1', env_content: ENV });
    expect(JSON.parse(seen[0]!.body)).toEqual({ envContent: ENV });
  });

  it('browses the default branch of a repository when none is given', async () => {
    replies.set('GET /api/gitops/repositories/r1/branches', { body: JSON.stringify({ success: true, data: { branches: [{ name: 'dev' }, { name: 'trunk', isDefault: true }] } }) });
    const client = await connect();
    await call(client, 'git_repository_files', { repository_id: 'r1', path: 'stacks' });
    await call(client, 'git_repository_files', { repository_id: 'r1', branch: 'dev' });
    expect(seen.map((request) => request.url)).toEqual([
      '/api/gitops/repositories/r1/branches',
      '/api/gitops/repositories/r1/files?branch=trunk&path=stacks',
      '/api/gitops/repositories/r1/files?branch=dev',
    ]);
  });

  it('returns short rows from the lists by default and the whole answer with verbose', async () => {
    const project = { id: 'p1', name: 'web', status: 'running', serviceCount: 2, runningCount: 2, gitOpsManagedBy: 's1', gitOpsSyncMode: 'deploy', envContent: ENV, composeContent: 'services: {}', updateInfo: { hasUpdate: true, serviceUpdates: { web: {} }, updateInfoByRef: { a: {} } } };
    replies.set('GET /api/agents/0/projects', { body: JSON.stringify({ success: true, data: [project], pagination: { totalItems: 1 } }) });
    replies.set('GET /api/agents/0/gitops/syncs', { body: JSON.stringify({ success: true, data: [sync], counts: { totalSyncs: 1 } }) });
    replies.set('GET /api/agents/0/containers', { body: JSON.stringify({ success: true, data: [{ id: 'c1', names: ['/web-1'], image: 'nginx', state: 'running', status: 'Up', ports: [{ privatePort: 80, publicPort: 8080, type: 'tcp' }, { privatePort: 443, type: 'tcp' }], labels: { 'com.docker.compose.project': 'web', other: 'x' }, mounts: [] }] }) });
    const client = await connect();

    expect(JSON.parse((await call(client, 'project_list')).text)).toEqual({
      success: true,
      data: [{ id: 'p1', name: 'web', status: 'running', serviceCount: 2, runningCount: 2, hasUpdate: true, gitSyncId: 's1', gitSyncMode: 'deploy' }],
      pagination: { totalItems: 1 },
    });
    expect(JSON.parse((await call(client, 'git_sync_list')).text)).toEqual({ success: true, data: [{ id: 's1', name: 'web', mode: 'deploy', repositoryName: 'infra', branch: 'main' }], counts: { totalSyncs: 1 } });
    expect(JSON.parse((await call(client, 'container_list')).text).data).toEqual([{ id: 'c1', name: 'web-1', image: 'nginx', state: 'running', status: 'Up', ports: ['8080->80/tcp'], project: 'web' }]);

    const verbose = JSON.parse((await call(client, 'project_list', { verbose: true })).text);
    expect(verbose.data[0].updateInfo.updateInfoByRef).toEqual({ a: {} });
    expect(verbose.data[0].envContent).toBe(MASKED);
  });

  it('reaches the backup endpoints and the import', async () => {
    const client = await connect();
    await call(client, 'git_sync_backup_preview', { sync_id: 's1' });
    await call(client, 'git_sync_backup_history', { sync_id: 's1', limit: 5 });
    await call(client, 'git_sync_backup_history', { sync_id: 's1', commit: 'abc123' });
    await call(client, 'git_sync_backup_resolve', { sync_id: 's1', strategy: 'use_arcane' });
    await call(client, 'git_sync_import', { syncs: [{ syncName: 'web', gitRepo: 'infra', branch: 'main', dockerComposePath: 'compose.yaml' }] });
    expect(seen.map((request) => `${request.method} ${request.url} ${request.body}`)).toEqual([
      'GET /api/agents/0/gitops/syncs/s1/backup/preview ',
      'GET /api/agents/0/gitops/syncs/s1/backup/history?limit=5 ',
      'GET /api/agents/0/gitops/syncs/s1/backup/history/abc123 ',
      'POST /api/agents/0/gitops/syncs/s1/backup/resolve {"strategy":"use_arcane"}',
      'POST /api/agents/0/gitops/syncs/import [{"syncName":"web","gitRepo":"infra","branch":"main","dockerComposePath":"compose.yaml","autoSync":false,"syncInterval":60}]',
    ]);
  });
});

describe('feedback round 2: container env, wider names, URL passwords, compose and logs', () => {
  it('masks credential-named entries of a container environment, in a list and in a map', async () => {
    const container = { id: 'c1', config: { env: ['API_TOKEN=x', 'PATH=/usr/bin', 'PWD=/app', 'DB_PWD=p', 'DATABASE_URL=postgres://app:s3cret@db:5432/app', 'BASIC_AUTH=u:p', 'SENTRY_DSN=https://k@sentry.io/1', 'DISCORD_WEBHOOK=https://d/x', 'REF=${DB_PASSWORD}'] }, environment: { GF_SECURITY_ADMIN_PASSWORD: 'admin', TZ: 'UTC' } };
    replies.set('GET /api/agents/0/containers/c1', { body: JSON.stringify({ success: true, data: container }) });
    const client = await connect();
    const expected = {
      id: 'c1',
      config: { env: ['API_TOKEN=********', 'PATH=/usr/bin', 'PWD=/app', 'DB_PWD=********', 'DATABASE_URL=postgres://app:********@db:5432/app', 'BASIC_AUTH=********', 'SENTRY_DSN=********', 'DISCORD_WEBHOOK=********', 'REF=${DB_PASSWORD}'] },
      environment: { GF_SECURITY_ADMIN_PASSWORD: '********', TZ: 'UTC' },
    };
    expect(JSON.parse((await call(client, 'container_get', { container_id: 'c1' })).text).data).toEqual(expected);
    expect(JSON.parse((await call(client, 'arcane_api_request', { method: 'GET', path: '/agents/0/containers/c1' })).text).data).toEqual(expected);
    expect(JSON.parse((await call(client, 'container_get', { container_id: 'c1', show_env_values: true })).text).data).toEqual(container);
  });

  it('masks compose content and refuses to write a masked compose file back', async () => {
    const compose = ['services:', '  db:', '    image: postgres:16', '    environment:', '      POSTGRES_PASSWORD: example', '      POSTGRES_DB: app', '      - API_KEY=abc', '      - "SMTP_PASS=x y"', '      - TZ=UTC', '      - URL=redis://default:pw@cache:6379', '      - REF=${API_KEY}', 'secrets:', '  db_password:', '    file: ./pw.txt'].join('\n');
    const masked = ['services:', '  db:', '    image: postgres:16', '    environment:', '      POSTGRES_PASSWORD: ********', '      POSTGRES_DB: app', '      - API_KEY=********', '      - "SMTP_PASS=********"', '      - TZ=UTC', '      - URL=redis://default:********@cache:6379', '      - REF=${API_KEY}', 'secrets:', '  db_password:', '    file: ./pw.txt'].join('\n');
    replies.set('GET /api/agents/0/projects/p1', { body: JSON.stringify({ success: true, data: { id: 'p1', composeContent: compose, overrideContent: compose } }) });
    const client = await connect();
    const shown = JSON.parse((await call(client, 'project_get', { project_id: 'p1' })).text).data;
    expect(shown.composeContent).toBe(masked);
    expect(shown.overrideContent).toBe(masked);
    expect(JSON.parse((await call(client, 'project_get', { project_id: 'p1', show_env_values: true })).text).data.composeContent).toBe(compose);

    seen.length = 0;
    expect((await call(client, 'project_update', { project_id: 'p1', compose_content: masked })).isError).toBe(true);
    expect(seen).toEqual([]);
    expect((await call(client, 'project_update', { project_id: 'p1', compose_content: compose })).isError).toBe(false);
    expect(seen.length).toBe(1);
  });

  it('masks credential pairs and URL passwords in container logs', async () => {
    const logs = 'starting with API_TOKEN=abc123 PORT=8080\nconnecting to postgres://app:s3cret@db/app\nrequest id=7 status=200\npassword="two words" done';
    replies.set('GET /api/agents/0/containers/c1/logs/download', { type: 'application/octet-stream', body: logs });
    const client = await connect();
    expect((await call(client, 'container_logs', { container_id: 'c1' })).text).toBe(
      'starting with API_TOKEN=******** PORT=8080\nconnecting to postgres://app:********@db/app\nrequest id=7 status=200\npassword=******** done',
    );
    expect((await call(client, 'container_logs', { container_id: 'c1', show_env_values: true })).text).toBe(logs);
  });
});

describe('feedback round 3: name segments, switches, defaults, commands, labels, log formats', () => {
  it('reads names in segments and leaves switches visible', () => {
    const masked = ['API_KEY', 'APIKEY', 'PGPASSWORD', 'SMTP_PASS', 'PGPASS', 'DB_PWD', 'BASIC_AUTH', 'AUTHORIZATION', 'SESSION_COOKIE', 'SENTRY_DSN', 'DISCORD_WEBHOOK_URL', 'CLIENT_SECRET', 'GITHUB_TOKEN', 'x.basicauth.password', '--registry-token', 'AWS_CREDENTIALS'];
    const shown = ['AUTHOR', 'ENABLE_AUTHOR', 'SSH_AUTH_SOCK', 'GF_AUTH_ANONYMOUS_ENABLED', 'BYPASS', 'COMPASS_URL', 'PWD', 'OLDPWD', 'KEYBOARD', 'TOKENIZER', 'PORT', 'DSNAME', 'PASSENGER_COUNT'];
    expect(masked.filter((name) => !isSecretName(name))).toEqual([]);
    expect(shown.filter((name) => isSecretName(name))).toEqual([]);
    expect(maskEnvContent('ENABLE_AUTH=true\nREQUIRE_TOKEN=false\nUSE_API_KEY="yes"\nENABLE_AUTH=ldap-secret')).toBe('ENABLE_AUTH=true\nREQUIRE_TOKEN=false\nUSE_API_KEY="yes"\nENABLE_AUTH=********');
  });

  it('masks the default of a variable reference and lowercase compose keys', async () => {
    const compose = ['    environment:', '      - DB_PASSWORD=${DB_PASSWORD:-fake-default}', '      - API_KEY=${API_KEY}', '      DB_PASSWORD: "${DB_PASSWORD:-fake-default}"', '      password: fake123', '      author: someone', '      auth_enabled: true'].join('\n');
    const masked = ['    environment:', '      - DB_PASSWORD=${DB_PASSWORD:-********}', '      - API_KEY=${API_KEY}', '      DB_PASSWORD: "${DB_PASSWORD:-********}"', '      password: ********', '      author: someone', '      auth_enabled: true'].join('\n');
    replies.set('GET /api/agents/0/projects/p1', { body: JSON.stringify({ success: true, data: { composeContent: compose } }) });
    const client = await connect();
    expect(JSON.parse((await call(client, 'project_get', { project_id: 'p1' })).text).data.composeContent).toBe(masked);
    seen.length = 0;
    expect((await call(client, 'project_update', { project_id: 'p1', compose_content: masked })).isError).toBe(true);
    expect(seen).toEqual([]);
  });

  it('masks credential flags in command lines and credential-named labels', async () => {
    const container = {
      config: { cmd: ['run', '--token', 'fake123', '--port', '8080', '--api-key=fake456', '-v'], entrypoint: ['/bin/app', '--password', 'fake789'], healthcheck: { test: ['CMD', 'curl', '--user-token', 'fake000', 'http://u:pw@localhost/'] } },
      command: 'run --token fake123 --port 8080',
      labels: { 'x.basicauth.password': 'fake123', 'traefik.http.routers.web.rule': 'Host(`a.b`)', 'com.docker.compose.project': 'web', 'auth.enabled': 'true' },
    };
    replies.set('GET /api/agents/0/containers/c1', { body: JSON.stringify({ success: true, data: container }) });
    const client = await connect();
    expect(JSON.parse((await call(client, 'container_get', { container_id: 'c1' })).text).data).toEqual({
      config: { cmd: ['run', '--token', '********', '--port', '8080', '--api-key=********', '-v'], entrypoint: ['/bin/app', '--password', '********'], healthcheck: { test: ['CMD', 'curl', '--user-token', '********', 'http://u:********@localhost/'] } },
      command: 'run --token ******** --port 8080',
      labels: { 'x.basicauth.password': '********', 'traefik.http.routers.web.rule': 'Host(`a.b`)', 'com.docker.compose.project': 'web', 'auth.enabled': 'true' },
    });
    expect(JSON.parse((await call(client, 'container_get', { container_id: 'c1', show_env_values: true })).text).data).toEqual(container);
  });

  it('masks JSON pairs and Authorization values in log lines', () => {
    expect(maskText('{"token":"fake123","user":"bob","enabled":"true"}')).toBe('{"token":"********","user":"bob","enabled":"true"}');
    expect(maskText('> Authorization: Bearer fake123\n> Accept: */*')).toBe('> Authorization: Bearer ********\n> Accept: */*');
    expect(maskText('authorization=Basic dTpw next')).toBe('authorization=Basic ******** next');
    expect(maskText('GET /items?page=2 took 3ms author=bob --verbose --count 3')).toBe('GET /items?page=2 took 3ms author=bob --verbose --count 3');
    // A known limit: a plain "name: value" in a log line is left as it is.
    expect(maskText('password: fake123')).toBe('password: fake123');
  });
});

describe('feedback round 4: sync delete with its project, required-variable messages', () => {
  it('deletes the project of a compose sync after the sync, and keeps volumes unless asked', async () => {
    replies.set('GET /api/agents/0/gitops/syncs/s1', { body: JSON.stringify({ success: true, data: { id: 's1', projectId: 'p1', projectName: 'web', targetType: 'project' } }) });
    replies.set('DELETE /api/agents/0/gitops/syncs/s1', { body: JSON.stringify({ success: true, data: { message: 'Sync deleted successfully' } }) });
    const client = await connect();
    expect(JSON.parse((await call(client, 'git_sync_delete', { sync_id: 's1', remove_project: true })).text)).toEqual({ sync_deleted: true, message: 'Sync deleted successfully', project_id: 'p1', project_name: 'web', project_deleted: true });
    expect(seen.map((request) => `${request.method} ${request.url} ${request.body}`)).toEqual([
      'GET /api/agents/0/gitops/syncs/s1 ',
      'DELETE /api/agents/0/gitops/syncs/s1 ',
      'DELETE /api/agents/0/projects/p1 {"removeFiles":true,"removeVolumes":false}',
    ]);
    seen.length = 0;
    await call(client, 'git_sync_delete', { sync_id: 's1', remove_project: true, remove_volumes: true });
    expect(seen[2]!.body).toBe('{"removeFiles":true,"removeVolumes":true}');
    seen.length = 0;
    await call(client, 'git_sync_delete', { sync_id: 's1' });
    expect(seen.map((request) => `${request.method} ${request.url}`)).toEqual(['DELETE /api/agents/0/gitops/syncs/s1']);
  });

  it('says so when the sync is gone and the project could not be deleted', async () => {
    replies.set('GET /api/agents/0/gitops/syncs/s1', { body: JSON.stringify({ success: true, data: { id: 's1', projectId: 'p1', projectName: 'web' } }) });
    replies.set('DELETE /api/agents/0/projects/p1', { status: 500, body: JSON.stringify({ detail: 'Failed to destroy project: required variable SLACK_BOT_TOKEN is missing a value' }) });
    const client = await connect();
    const result = await call(client, 'git_sync_delete', { sync_id: 's1', remove_project: true });
    expect(result.isError).toBe(false);
    const answer = JSON.parse(result.text);
    expect(answer).toMatchObject({ sync_deleted: true, project_deleted: false, project_id: 'p1' });
    expect(answer.project_error).toContain('required variable SLACK_BOT_TOKEN is missing a value');
    expect(answer.next).toContain('project_update');

    const direct = await call(client, 'project_delete', { project_id: 'p1' });
    expect(direct.isError).toBe(true);
    expect(direct.text).toContain('give them any value with project_update');
  });

  it('uses the swarm flag of Arcane for a swarm stack sync', async () => {
    replies.set('GET /api/agents/0/gitops/syncs/s1', { body: JSON.stringify({ success: true, data: { id: 's1', targetType: 'swarm_stack', projectName: 'web' } }) });
    const client = await connect();
    await call(client, 'git_sync_delete', { sync_id: 's1', remove_project: true });
    expect(seen.map((request) => `${request.method} ${request.url}`)).toEqual(['GET /api/agents/0/gitops/syncs/s1', 'DELETE /api/agents/0/gitops/syncs/s1?removeStack=true']);
  });

  it('leaves the message of a required variable readable and still masks defaults', () => {
    const compose = ['      - SLACK_BOT_TOKEN=${SLACK_BOT_TOKEN:?set SLACK_BOT_TOKEN}', '      - API_KEY=${API_KEY?missing}', '      DB_PASSWORD: ${DB_PASSWORD:?required}', '      - DB_PASSWORD=${DB_PASSWORD:-fake}', '      - DB_PASSWORD=${DB_PASSWORD-fake}'].join('\n');
    expect(maskComposeContent(compose)).toBe(
      ['      - SLACK_BOT_TOKEN=${SLACK_BOT_TOKEN:?set SLACK_BOT_TOKEN}', '      - API_KEY=${API_KEY?missing}', '      DB_PASSWORD: ${DB_PASSWORD:?required}', '      - DB_PASSWORD=${DB_PASSWORD:-********}', '      - DB_PASSWORD=${DB_PASSWORD-********}'].join('\n'),
    );
  });
});

describe('feedback round 5: import entries, validation details', () => {
  it('refuses an import entry with an unknown or missing field before anything is sent', async () => {
    const client = await connect();
    const entry = { syncName: 'web', gitRepo: 'infra', branch: 'main', dockerComposePath: 'compose.yaml' };
    expect((await call(client, 'git_sync_import', { syncs: [{ ...entry, somethingElse: 1 }] })).isError).toBe(true);
    expect((await call(client, 'git_sync_import', { syncs: [{ syncName: 'web', branch: 'main', dockerComposePath: 'compose.yaml' }] })).isError).toBe(true);
    expect(seen).toEqual([]);
    await call(client, 'git_sync_import', { syncs: [{ ...entry, autoSync: true, syncInterval: 15, redeployPolicy: 'never' }] });
    expect(JSON.parse(seen[0]!.body)).toEqual([{ ...entry, autoSync: true, syncInterval: 15, redeployPolicy: 'never' }]);
  });

  it('passes on which fields Arcane rejected', async () => {
    replies.set('POST /api/agents/0/gitops/syncs/import', {
      status: 422,
      type: 'application/problem+json',
      body: JSON.stringify({ title: 'Unprocessable Entity', status: 422, detail: 'validation failed', errors: [{ location: 'body[0].syncInterval', message: 'expected required property syncInterval to be present' }] }),
    });
    const client = await connect();
    const result = await call(client, 'git_sync_import', { syncs: [{ syncName: 'web', gitRepo: 'infra', branch: 'main', dockerComposePath: 'compose.yaml' }] });
    expect(result.isError).toBe(true);
    expect(result.text).toBe('Arcane answered 422 Unprocessable Entity: validation failed; body[0].syncInterval: expected required property syncInterval to be present');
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
