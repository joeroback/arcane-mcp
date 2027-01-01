// Live tests: every tool against a real Arcane (with Docker) and a Gitea server.
// The stack is tests/live/compose.yaml; tests/live/README.md says how to start it.
// The tests run in order and build on each other: repository -> sync -> project -> containers.
import { generateKeyPairSync } from 'node:crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { allTools, createServer } from '../../src/server.js';

const ARCANE_URL = process.env.ARCANE_URL ?? 'http://127.0.0.1:3552';
const ARCANE_API_KEY = process.env.ARCANE_API_KEY ?? '';
const GITEA_URL = process.env.GITEA_URL ?? 'http://127.0.0.1:3000';
/** The address of Gitea as Arcane's container reaches it. */
const GITEA_INTERNAL_URL = process.env.GITEA_INTERNAL_URL ?? 'http://gitea:3000';
const GITEA_USER = process.env.GITEA_USER ?? 'ci';
const GITEA_PASSWORD = process.env.GITEA_PASSWORD ?? '';

const PREFIX = 'mcp-live';
const REPO = `${PREFIX}-stacks`;
const IMAGE = 'busybox';
const COMPOSE = (tag: string) => `services:\n  web:\n    image: ${IMAGE}:${tag}\n    command: ["sleep", "3600"]\n    stop_grace_period: 1s\n`;

let client: Client;
const called = new Set<string>();
const ids: Record<string, string> = {};

interface Outcome {
  text: string;
  isError: boolean;
  json: any;
  data: any;
}

async function call(name: string, args: Record<string, unknown> = {}): Promise<Outcome> {
  called.add(name);
  const result = (await client.callTool({ name, arguments: args }, undefined, { timeout: 280_000 })) as { content: { text: string }[]; isError?: boolean };
  const text = result.content[0]?.text ?? '';
  let json: any;
  try {
    json = JSON.parse(text);
  } catch {
    json = undefined;
  }
  return { text, isError: result.isError === true, json, data: json?.data ?? json };
}

/** A call that has to succeed. */
async function ok(name: string, args: Record<string, unknown> = {}): Promise<Outcome> {
  const outcome = await call(name, args);
  expect(outcome.isError, `${name} ${JSON.stringify(args)} -> ${outcome.text.slice(0, 600)}`).toBe(false);
  return outcome;
}

async function gitea(method: string, path: string, body?: unknown): Promise<any> {
  const response = await fetch(`${GITEA_URL}/api/v1${path}`, {
    method,
    headers: { Authorization: `Basic ${Buffer.from(`${GITEA_USER}:${GITEA_PASSWORD}`).toString('base64')}`, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`Gitea ${method} ${path}: ${response.status} ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : null;
}

async function putFile(path: string, content: string): Promise<void> {
  const existing = await fetch(`${GITEA_URL}/api/v1/repos/${GITEA_USER}/${REPO}/contents/${path}`, {
    headers: { Authorization: `Basic ${Buffer.from(`${GITEA_USER}:${GITEA_PASSWORD}`).toString('base64')}` },
  });
  const sha = existing.ok ? ((await existing.json()) as { sha: string }).sha : undefined;
  await gitea(sha ? 'PUT' : 'POST', `/repos/${GITEA_USER}/${REPO}/contents/${path}`, { content: Buffer.from(content).toString('base64'), message: `update ${path}`, branch: 'main', sha });
}

async function waitFor<T>(what: string, read: () => Promise<T | undefined | null | false>, seconds = 90): Promise<T> {
  const deadline = Date.now() + seconds * 1000;
  for (;;) {
    const value = await read();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
}

const rows = (outcome: Outcome): any[] => (Array.isArray(outcome.data) ? outcome.data : []);

beforeAll(async () => {
  expect(ARCANE_API_KEY, 'ARCANE_API_KEY must be set').not.toBe('');
  const server = createServer({ url: ARCANE_URL, apiKey: ARCANE_API_KEY });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  client = new Client({ name: 'live', version: '0' });
  await client.connect(clientSide);

  // A repository in Gitea with one compose stack.
  await fetch(`${GITEA_URL}/api/v1/repos/${GITEA_USER}/${REPO}`, { method: 'DELETE', headers: { Authorization: `Basic ${Buffer.from(`${GITEA_USER}:${GITEA_PASSWORD}`).toString('base64')}` } });
  await gitea('POST', '/user/repos', { name: REPO, auto_init: true, default_branch: 'main', private: true });
  await putFile('web/compose.yaml', COMPOSE('1.36'));
  await putFile('second/compose.yaml', COMPOSE('1.36'));
});

afterAll(async () => {
  await client?.close();
});

describe('instance', () => {
  it('reports the version and the environments', async () => {
    expect((await ok('arcane_version')).text).toContain('3.6.0');
    const environments = await ok('environment_list');
    expect(rows(environments).map((row) => row.id)).toContain('0');
    expect((await ok('environment_list', { verbose: true })).text.length).toBeGreaterThan(environments.text.length);
    expect((await ok('environment_get', { environment_id: '0' })).data.id).toBe('0');
  });

  it('searches the API index and calls an endpoint through the generic tool', async () => {
    const found = await ok('arcane_api_search', { query: 'gitops syncs' });
    expect(found.json.total).toBeGreaterThan(0);
    const answer = await ok('arcane_api_request', { method: 'GET', path: '/agents/0/gitops/syncs', query: { limit: 1 } });
    expect(answer.json.success).toBe(true);
    expect((await call('arcane_api_request', { method: 'GET', path: '/no/such/endpoint' })).isError).toBe(true);
  });
});

describe('git credentials', () => {
  it('creates, lists, updates and deletes an http credential', async () => {
    const created = await ok('git_credential_create', { name: `${PREFIX}-http`, auth_type: 'http', host: 'gitea', username: GITEA_USER, token: GITEA_PASSWORD });
    ids.httpCredential = created.data.id;
    expect(created.text).not.toContain(GITEA_PASSWORD);
    expect((await ok('git_credential_list')).text).toContain(`${PREFIX}-http`);
    expect((await ok('git_credential_update', { credential_id: ids.httpCredential, name: `${PREFIX}-http2` })).data.name).toBe(`${PREFIX}-http2`);
    await ok('git_credential_delete', { credential_id: ids.httpCredential });
    expect((await ok('git_credential_list')).text).not.toContain(`${PREFIX}-http2`);
  });

  it('stores an ssh credential and returns only its public key', async () => {
    const { privateKey } = generateKeyPairSync('ed25519', { privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
    const created = await ok('git_credential_create', { name: `${PREFIX}-ssh`, auth_type: 'ssh', host: 'gitea', ssh_key: privateKey });
    expect(created.text).not.toContain('PRIVATE KEY');
    const publicKey = await ok('git_credential_public_key', { credential_id: created.data.id });
    expect(publicKey.text).toContain('ssh-ed25519');
    await ok('git_credential_delete', { credential_id: created.data.id });
  });
});

describe('git repositories', () => {
  it('creates a repository and reads it back without its token', async () => {
    const created = await ok('git_repository_create', {
      name: `${PREFIX}-repo`,
      url: `${GITEA_INTERNAL_URL}/${GITEA_USER}/${REPO}.git`,
      auth_type: 'http',
      username: GITEA_USER,
      token: GITEA_PASSWORD,
      description: 'live test',
    });
    ids.repository = created.data.id;
    expect(created.text).not.toContain(GITEA_PASSWORD);
    expect(rows(await ok('git_repository_list', { search: PREFIX })).map((row) => row.name)).toContain(`${PREFIX}-repo`);
    const read = await ok('git_repository_get', { repository_id: ids.repository });
    expect(read.data.hasToken).toBe(true);
    expect(read.text).not.toContain(GITEA_PASSWORD);
    expect((await ok('git_repository_update', { repository_id: ids.repository, description: 'changed' })).data.description).toBe('changed');
  });

  it('tests the connection and browses branches and files', async () => {
    await ok('git_repository_test', { repository_id: ids.repository });
    expect((await ok('git_repository_branches', { repository_id: ids.repository })).text).toContain('main');
    expect((await ok('git_repository_files', { repository_id: ids.repository })).text).toContain('web');
    expect((await ok('git_repository_files', { repository_id: ids.repository, branch: 'main', path: 'web' })).text).toContain('compose.yaml');
  });

  it('reports a wrong id as an error', async () => {
    const missing = await call('git_repository_get', { repository_id: 'does-not-exist' });
    expect(missing.isError).toBe(true);
    expect(missing.text).toContain('404');
  });
});

describe('git sync: deploy', () => {
  it('creates a sync that deploys and starts the project on its first run', async () => {
    const created = await ok('git_sync_create', {
      name: `${PREFIX}-web`,
      repository_id: ids.repository,
      branch: 'main',
      compose_path: 'web/compose.yaml',
      redeploy_policy: 'always',
      auto_sync: false,
      env_content: 'API_TOKEN=live-secret-value\nPORT=8080\n',
    });
    ids.sync = created.data.id;
    ids.project = created.data.projectId;
    expect(created.data.lastSyncStatus, created.text.slice(0, 800)).toBe('success');
    expect(created.text).not.toContain('live-secret-value');
    expect(ids.project).toBeTruthy();
  });

  it('lists and reads the sync, masked unless asked', async () => {
    expect(rows(await ok('git_sync_list')).map((row) => row.name)).toContain(`${PREFIX}-web`);
    expect((await ok('git_sync_list', { verbose: true, repository_id: ids.repository })).text).not.toContain('live-secret-value');
    expect((await ok('git_sync_get', { sync_id: ids.sync })).data.envContent).toContain('API_TOKEN=********');
    expect((await ok('git_sync_get', { sync_id: ids.sync, show_env_values: true })).data.envContent).toContain('API_TOKEN=live-secret-value');
    expect((await ok('git_sync_status', { sync_id: ids.sync, check_drift: true })).data.lastSyncStatus).toBe('success');
    expect((await ok('git_sync_files', { sync_id: ids.sync })).text).toContain('web');
    const refused = await call('git_sync_update', { sync_id: ids.sync, env_content: 'API_TOKEN=********\n' });
    expect(refused.isError).toBe(true);
  });

  it('started a container for the project', async () => {
    const container = await waitFor('the container of the project', async () => rows(await ok('container_list', { search: `${PREFIX}-web`, limit: 50 })).find((row) => row.state === 'running'));
    ids.container = container.id;
    const project = await ok('project_get', { project_id: ids.project });
    expect(project.data.composeContent).toContain(`${IMAGE}:1.36`);
    expect(project.data.envContent).toContain('API_TOKEN=********');
    expect(rows(await ok('project_list', { search: PREFIX })).map((row) => row.id)).toContain(ids.project);
  });

  it('updates the sync and runs it again after a change in git', async () => {
    expect((await ok('git_sync_update', { sync_id: ids.sync, sync_interval: 30 })).data.syncInterval).toBe(30);
    const skipped = await ok('git_sync_run', { sync_id: ids.sync, changed_files_only: true });
    expect(skipped.text).not.toContain('live-secret-value');
    await putFile('web/compose.yaml', COMPOSE('1.36.1'));
    await ok('git_sync_run', { sync_id: ids.sync });
    const project = await waitFor('the new compose content', async () => {
      const read = await ok('project_get', { project_id: ids.project });
      return read.data.composeContent?.includes('1.36.1') ? read : undefined;
    });
    expect(project.data.composeContent).toContain(`${IMAGE}:1.36.1`);
  });
});

describe('containers', () => {
  it('reads a container, its logs, and restarts it', async () => {
    const container = await waitFor('a running container', async () => rows(await ok('container_list', { search: `${PREFIX}-web`, status: 'running', limit: 50 }))[0]);
    ids.container = container.id;
    expect((await ok('container_get', { container_id: ids.container })).data.id).toBe(ids.container);
    expect((await ok('container_logs', { container_id: ids.container, tail: 20 })).isError).toBe(false);
    await ok('container_action', { container_id: ids.container, action: 'restart' });
    await ok('container_action', { container_id: ids.container, action: 'stop' });
    await ok('container_delete', { container_id: ids.container, force: true });
    expect(rows(await ok('container_list', { search: `${PREFIX}-web`, limit: 50 })).map((row) => row.id)).not.toContain(ids.container);
  });
});

describe('projects', () => {
  it('brings the synced project up, restarts it and takes it down', async () => {
    await ok('project_deploy', { project_id: ids.project, action: 'up' });
    await waitFor('the project to run', async () => rows(await ok('container_list', { search: `${PREFIX}-web`, status: 'running', limit: 50 }))[0]);
    await ok('project_action', { project_id: ids.project, action: 'restart' });
    await ok('project_deploy', { project_id: ids.project, action: 'pull' });
    await ok('project_action', { project_id: ids.project, action: 'down' });
  });

  it('creates, updates, deploys and deletes a project of its own', async () => {
    const created = await ok('project_create', { name: `${PREFIX}-own`, compose_content: COMPOSE('1.36'), env_content: 'DB_PASSWORD=own-secret\nMODE=test\n' });
    ids.ownProject = created.data.id;
    expect(created.text).not.toContain('own-secret');
    const updated = await ok('project_update', { project_id: ids.ownProject, env_content: 'DB_PASSWORD=own-secret-2\nMODE=live\n' });
    expect(updated.text).not.toContain('own-secret-2');
    const read = await ok('project_get', { project_id: ids.ownProject, show_env_values: true });
    expect(read.data.envContent).toContain('DB_PASSWORD=own-secret-2');
    await ok('project_deploy', { project_id: ids.ownProject, action: 'up' });
    await waitFor('the own project to run', async () => rows(await ok('container_list', { search: `${PREFIX}-own`, status: 'running', limit: 50 }))[0]);
  });
});

describe('git sync: backup', () => {
  it('backs a project up to the repository and shows preview and history', async () => {
    const created = await ok('git_sync_create', {
      name: `${PREFIX}-backup`,
      repository_id: ids.repository,
      branch: 'main',
      compose_path: 'compose.yaml',
      mode: 'backup',
      project_id: ids.ownProject,
      backup_directory: 'backups/own',
      auto_sync: false,
    });
    ids.backupSync = created.data.id;
    await ok('git_sync_backup_preview', { sync_id: ids.backupSync });
    await ok('git_sync_run', { sync_id: ids.backupSync });
    const history = await ok('git_sync_backup_history', { sync_id: ids.backupSync, limit: 5 });
    const commit = history.text.match(/"(?:commit|hash|sha)":"([0-9a-f]{7,40})"/)?.[1];
    expect(commit, history.text.slice(0, 500)).toBeTruthy();
    await ok('git_sync_backup_history', { sync_id: ids.backupSync, commit });
    await ok('git_sync_backup_resolve', { sync_id: ids.backupSync, strategy: 'use_arcane' });
    const pushed = await gitea('GET', `/repos/${GITEA_USER}/${REPO}/contents/backups/own?ref=main`);
    expect(JSON.stringify(pushed)).toContain('compose.yaml');
  });

  it('deletes the backup sync and keeps its project', async () => {
    await ok('git_sync_delete', { sync_id: ids.backupSync });
    expect((await ok('project_get', { project_id: ids.ownProject })).data.id).toBe(ids.ownProject);
    await ok('project_delete', { project_id: ids.ownProject, remove_files: true, remove_volumes: true });
    expect((await call('project_get', { project_id: ids.ownProject })).isError).toBe(true);
  });
});

describe('git sync: import and delete', () => {
  it('imports a sync by repository name', async () => {
    const refused = await call('git_sync_import', { syncs: [{ syncName: `${PREFIX}-bad`, gitRepo: `${PREFIX}-repo`, branch: 'main', dockerComposePath: 'second/compose.yaml', nope: true }] });
    expect(refused.isError).toBe(true);
    await ok('git_sync_import', { syncs: [{ syncName: `${PREFIX}-second`, gitRepo: `${PREFIX}-repo`, branch: 'main', dockerComposePath: 'second/compose.yaml', redeployPolicy: 'never' }] });
    const imported = rows(await ok('git_sync_list', { search: `${PREFIX}-second` }))[0];
    expect(imported?.name).toBe(`${PREFIX}-second`);
    ids.importedSync = imported.id;
    ids.importedProject = imported.projectId;
  });

  it('refuses to delete a repository that syncs still use', async () => {
    expect((await call('git_repository_delete', { repository_id: ids.repository })).isError).toBe(true);
  });

  it('deletes syncs with and without their project', async () => {
    const removed = await ok('git_sync_delete', { sync_id: ids.importedSync, remove_project: true });
    expect(removed.json).toMatchObject({ sync_deleted: true, project_deleted: true });
    expect((await call('project_get', { project_id: ids.importedProject })).isError).toBe(true);

    await ok('git_sync_delete', { sync_id: ids.sync });
    expect((await ok('project_get', { project_id: ids.project })).data.id).toBe(ids.project);
    await ok('project_delete', { project_id: ids.project, remove_files: true });
    await ok('git_repository_delete', { repository_id: ids.repository });
    expect(rows(await ok('git_repository_list', { search: PREFIX }))).toEqual([]);
  });
});

describe('images, volumes, networks', () => {
  it('pulls, lists, reads and deletes an image', async () => {
    await ok('image_pull', { image: IMAGE, tag: 'musl' });
    const image = await waitFor('the pulled image', async () => rows(await ok('image_list', { search: IMAGE, limit: 100 })).find((row) => row.tag === 'musl'));
    expect((await ok('image_get', { image_id: image.id })).data.id).toBe(image.id);
    await ok('image_delete', { image_id: image.id, force: true });
    await ok('image_prune', { dangling_only: true });
  });

  it('creates, lists, reads and deletes a volume', async () => {
    await ok('volume_create', { name: `${PREFIX}-volume`, labels: { purpose: 'live-test' } });
    expect(rows(await ok('volume_list', { search: PREFIX })).map((row) => row.name)).toContain(`${PREFIX}-volume`);
    expect((await ok('volume_get', { volume_name: `${PREFIX}-volume` })).data.name).toBe(`${PREFIX}-volume`);
    await ok('volume_delete', { volume_name: `${PREFIX}-volume` });
    await ok('volume_create', { name: `${PREFIX}-volume-2` });
    await ok('volume_prune');
  });

  it('creates, lists, reads and deletes a network', async () => {
    const created = await ok('network_create', { name: `${PREFIX}-network`, driver: 'bridge', labels: { purpose: 'live-test' } });
    const network = rows(await ok('network_list', { search: PREFIX })).find((row) => row.name === `${PREFIX}-network`);
    expect(network, created.text.slice(0, 300)).toBeTruthy();
    expect((await ok('network_get', { network_id: network.id })).text).toContain(`${PREFIX}-network`);
    await ok('network_delete', { network_id: network.id });
    await ok('network_create', { name: `${PREFIX}-network-2` });
    await ok('network_prune');
  });
});

describe('coverage', () => {
  it('called every tool of the server at least once', () => {
    expect(allTools.map((tool) => tool.name).filter((name) => !called.has(name))).toEqual([]);
  });
});
