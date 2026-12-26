import { z } from 'zod';
import { ArcaneError } from '../client.js';
import type { Answer, Branch, RepositoryRow, SyncRow } from '../types.js';
import { PROJECT_DELETE_HINT, body, compact, env, environmentArg, extraArg, listArgs, listQuery, seg, showEnvArg, tool, verboseArg, type Tool } from './define.js';

// Git repositories and credentials belong to the whole Arcane instance.
// Git syncs live inside one environment.

const repositoryFields = {
  url: z.string().optional().describe('Clone URL, https or ssh.'),
  auth_type: z.enum(['none', 'http', 'ssh']).optional().describe('How Arcane authenticates: none, http (username and token) or ssh (private key).'),
  username: z.string().optional().describe('User name for http authentication.'),
  token: z.string().optional().describe('Access token or password for http authentication.'),
  ssh_key: z.string().optional().describe('Private key for ssh authentication.'),
  credential_id: z.string().optional().describe('Use a stored git credential (git_credential_list) instead of a token or key given here.'),
  ssh_host_key_verification: z.enum(['strict', 'accept_new', 'skip']).optional().describe('How the ssh host key is checked.'),
  provider: z.enum(['github', 'gitlab', 'gitea', 'bitbucket']).optional().describe('Git hosting provider, if one of these.'),
  description: z.string().optional(),
  enabled: z.boolean().optional().describe('A disabled repository is not synced.'),
  commit_author_name: z.string().optional().describe('Author name for commits Arcane pushes (backup syncs).'),
  commit_author_email: z.string().optional().describe('Author e-mail for commits Arcane pushes.'),
  ...extraArg,
};

type Args = { extra?: Record<string, unknown>; [name: string]: unknown };

function repositoryBody(args: Args): Record<string, unknown> {
  return body(
    {
      name: args.name,
      url: args.url,
      authType: args.auth_type,
      username: args.username,
      token: args.token,
      sshKey: args.ssh_key,
      credentialId: args.credential_id,
      sshHostKeyVerification: args.ssh_host_key_verification,
      provider: args.provider,
      description: args.description,
      enabled: args.enabled,
      commitAuthorName: args.commit_author_name,
      commitAuthorEmail: args.commit_author_email,
    },
    args.extra,
  );
}

const credentialFields = {
  auth_type: z.enum(['http', 'ssh']).optional().describe('http (username and token) or ssh (private key).'),
  host: z.string().optional().describe('Git host the credential is for, for example github.com.'),
  username: z.string().optional(),
  token: z.string().optional().describe('Access token or password (http).'),
  ssh_key: z.string().optional().describe('Private key (ssh).'),
  ssh_key_passphrase: z.string().optional().describe('Passphrase of the private key, if it has one.'),
};

function credentialBody(args: Args): Record<string, unknown> {
  return body({
    name: args.name,
    authType: args.auth_type,
    host: args.host,
    username: args.username,
    token: args.token,
    sshKey: args.ssh_key,
    sshKeyPassphrase: args.ssh_key_passphrase,
  });
}

const syncFields = {
  branch: z.string().optional().describe('Branch to sync.'),
  compose_path: z.string().optional().describe('Path of the compose file inside the repository, for example "stacks/web/compose.yaml".'),
  compose_override_path: z.string().optional().describe('Path of a compose override file inside the repository.'),
  project_name: z.string().optional().describe('Name of the project the sync creates or manages. Defaults to the sync name.'),
  auto_sync: z.boolean().optional().describe('Run the sync on a schedule.'),
  sync_interval: z.number().int().min(1).optional().describe('Minutes between scheduled runs.'),
  sync_directory: z.boolean().optional().describe('Sync the whole directory of the compose file, not only the compose file.'),
  redeploy_policy: z.enum(['running', 'always', 'never']).optional().describe('When a run redeploys the project: only if it is running, always, or never.'),
  pull_image_after_sync: z.boolean().optional().describe('Pull images after a run.'),
  env_content: z.string().optional().describe('Content of a .env file Arcane adds to the project.'),
  backup_on_save: z.boolean().optional().describe('Backup and bidirectional syncs: push when project files are saved in Arcane.'),
  backup_paths: z.array(z.string()).optional().describe('Backup and bidirectional syncs: project paths to push.'),
  commit_message: z.string().optional().describe('Backup and bidirectional syncs: commit message for pushes.'),
  ...extraArg,
};

function syncBody(args: Args): Record<string, unknown> {
  return body(
    {
      name: args.name,
      repositoryId: args.repository_id,
      branch: args.branch,
      composePath: args.compose_path,
      composeOverridePath: args.compose_override_path,
      projectName: args.project_name,
      projectId: args.project_id,
      mode: args.mode,
      targetType: args.target_type,
      backupDirectory: args.backup_directory,
      autoSync: args.auto_sync,
      syncInterval: args.sync_interval,
      syncDirectory: args.sync_directory,
      redeployPolicy: args.redeploy_policy,
      pullImageAfterSync: args.pull_image_after_sync,
      envContent: args.env_content,
      backupOnSave: args.backup_on_save,
      backupPaths: args.backup_paths,
      commitMessage: args.commit_message,
    },
    args.extra,
  );
}

const repositoryId = z.string().describe('Git repository id, from git_repository_list.');
const credentialId = z.string().describe('Git credential id, from git_credential_list.');
const syncId = z.string().describe('Git sync id, from git_sync_list.');
const syncPath = (ctx: Parameters<Tool['run']>[0], args: { environment_id?: string; sync_id: string }) => `${env(ctx, args)}/gitops/syncs/${seg(args.sync_id)}`;

export const gitTools: Tool[] = [
  // ---- repositories ----
  tool({
    name: 'git_repository_list',
    title: 'List git repositories',
    description: 'List the git repositories configured in Arcane. Secrets are never returned, only whether one is stored.',
    kind: 'read',
    input: { ...listArgs, ...verboseArg },
    run: async (ctx, args) =>
      compact<RepositoryRow>(await ctx.client.request('GET', '/gitops/repositories', { query: listQuery(args) }), args.verbose, (r) => ({
        id: r.id, name: r.name, url: r.url, authType: r.authType, enabled: r.enabled, provider: r.provider, credentialId: r.credentialId, description: r.description,
      })),
  }),
  tool({
    name: 'git_repository_get',
    title: 'Get git repository',
    description: 'Get one git repository by id.',
    kind: 'read',
    input: { repository_id: repositoryId },
    run: (ctx, args) => ctx.client.request('GET', `/gitops/repositories/${seg(args.repository_id)}`),
  }),
  tool({
    name: 'git_repository_create',
    title: 'Create git repository',
    description: 'Add a git repository to Arcane so git syncs can use it. Give the URL and, for a private repository, either a stored credential or a token or ssh key.',
    kind: 'write',
    input: { name: z.string().describe('Name of the repository in Arcane.'), ...repositoryFields, url: z.string().describe('Clone URL, https or ssh.') },
    run: (ctx, args) => ctx.client.request('POST', '/gitops/repositories', { body: repositoryBody(args) }),
  }),
  tool({
    name: 'git_repository_update',
    title: 'Update git repository',
    description: 'Change a git repository. Only the fields given are changed.',
    kind: 'write',
    input: { repository_id: repositoryId, name: z.string().optional(), ...repositoryFields },
    run: (ctx, args) => ctx.client.request('PATCH', `/gitops/repositories/${seg(args.repository_id)}`, { body: repositoryBody(args) }),
  }),
  tool({
    name: 'git_repository_delete',
    title: 'Delete git repository',
    description: 'Remove a git repository from Arcane. Arcane refuses while git syncs still use it.',
    kind: 'destructive',
    input: { repository_id: repositoryId },
    run: (ctx, args) => ctx.client.request('DELETE', `/gitops/repositories/${seg(args.repository_id)}`),
  }),
  tool({
    name: 'git_repository_test',
    title: 'Test git repository',
    description: 'Check that Arcane can reach and authenticate to a git repository.',
    kind: 'read',
    input: { repository_id: repositoryId, branch: z.string().optional().describe('Branch to check; the default branch when omitted.') },
    run: (ctx, args) => ctx.client.request('POST', `/gitops/repositories/${seg(args.repository_id)}`, { query: { action: 'test', branch: args.branch } }),
  }),
  tool({
    name: 'git_repository_branches',
    title: 'List branches',
    description: 'List the branches of a git repository.',
    kind: 'read',
    input: { repository_id: repositoryId },
    run: (ctx, args) => ctx.client.request('GET', `/gitops/repositories/${seg(args.repository_id)}/branches`),
  }),
  tool({
    name: 'git_repository_files',
    title: 'Browse repository files',
    description: 'List the files and directories at a path of a branch, for example to find the compose file for a git sync.',
    kind: 'read',
    input: {
      repository_id: repositoryId,
      branch: z.string().optional().describe('Branch to browse; the default branch when omitted.'),
      path: z.string().optional().describe('Directory inside the repository; the root when omitted.'),
    },
    run: async (ctx, args) => {
      const repository = `/gitops/repositories/${seg(args.repository_id)}`;
      let branch = args.branch;
      if (!branch) {
        // Arcane requires a branch here, so look the default one up.
        const answer = (await ctx.client.request('GET', `${repository}/branches`)) as (Answer<{ branches?: Branch[] }> & { branches?: Branch[] }) | null;
        const branches = answer?.data?.branches ?? answer?.branches ?? [];
        branch = (branches.find((candidate) => candidate.isDefault) ?? branches[0])?.name;
        if (!branch) throw new Error('The repository reports no branches; give the branch argument.');
      }
      return ctx.client.request('GET', `${repository}/files`, { query: { branch, path: args.path } });
    },
  }),

  // ---- credentials ----
  tool({
    name: 'git_credential_list',
    title: 'List git credentials',
    description: 'List the stored git credentials that repositories can share. Secrets are never returned.',
    kind: 'read',
    input: {},
    run: (ctx) => ctx.client.request('GET', '/gitops/credentials'),
  }),
  tool({
    name: 'git_credential_create',
    title: 'Create git credential',
    description: 'Store a git credential (an http token or an ssh key) that several repositories can use.',
    kind: 'write',
    input: { name: z.string().describe('Name of the credential.'), ...credentialFields },
    run: (ctx, args) => ctx.client.request('POST', '/gitops/credentials', { body: credentialBody(args) }),
  }),
  tool({
    name: 'git_credential_update',
    title: 'Update git credential',
    description: 'Change a stored git credential. Only the fields given are changed.',
    kind: 'write',
    input: { credential_id: credentialId, name: z.string().optional(), ...credentialFields },
    run: (ctx, args) => ctx.client.request('PATCH', `/gitops/credentials/${seg(args.credential_id)}`, { body: credentialBody(args) }),
  }),
  tool({
    name: 'git_credential_delete',
    title: 'Delete git credential',
    description: 'Delete a stored git credential.',
    kind: 'destructive',
    input: { credential_id: credentialId },
    run: (ctx, args) => ctx.client.request('DELETE', `/gitops/credentials/${seg(args.credential_id)}`),
  }),
  tool({
    name: 'git_credential_public_key',
    title: 'Get credential public key',
    description: 'Get the public key of an ssh git credential, to add it as a deploy key on the git host.',
    kind: 'read',
    input: { credential_id: credentialId },
    run: (ctx, args) => ctx.client.request('GET', `/gitops/credentials/${seg(args.credential_id)}/public-key`),
  }),

  // ---- syncs ----
  tool({
    name: 'git_sync_list',
    title: 'List git syncs',
    description: 'List the git syncs of an environment with their last run status. A git sync deploys a compose project from a repository branch, or backs a project up to one.',
    kind: 'read',
    input: {
      ...environmentArg,
      ...listArgs,
      repository_id: z.string().optional().describe('Only syncs of this repository.'),
      project_id: z.string().optional().describe('Only syncs of this project.'),
      ...verboseArg,
    },
    run: async (ctx, args) =>
      compact<SyncRow>(
        await ctx.client.request('GET', `${env(ctx, args)}/gitops/syncs`, { query: { ...listQuery(args), repositoryId: args.repository_id, projectId: args.project_id } }),
        args.verbose,
        (s) => ({
          id: s.id, name: s.name, mode: s.mode, repositoryId: s.repositoryId, repositoryName: s.repository?.name, branch: s.branch, composePath: s.composePath,
          projectId: s.projectId, projectName: s.projectName, autoSync: s.autoSync, syncInterval: s.syncInterval,
          lastSyncStatus: s.lastSyncStatus, lastSyncAt: s.lastSyncAt, lastSyncCommit: s.lastSyncCommit, lastSyncError: s.lastSyncError, backupState: s.backupState,
        }),
      ),
  }),
  tool({
    name: 'git_sync_get',
    title: 'Get git sync',
    description: 'Get one git sync with its settings and the result of its last run.',
    kind: 'read',
    input: { ...environmentArg, sync_id: syncId, ...showEnvArg },
    run: (ctx, args) => ctx.client.request('GET', syncPath(ctx, args)),
  }),
  tool({
    name: 'git_sync_create',
    title: 'Create git sync',
    description:
      'Create a git sync. Mode "deploy" (default) pulls a compose file from a repository branch into a project and can redeploy it; "backup" pushes the files of an existing project to the repository; "bidirectional" does both. ' +
      'Arcane runs a new sync once, right away, inside this call: a deploy sync without project_id creates its project then. With redeploy_policy "running" (default) or "never" a new project gets its files and is not started; with "always" it is deployed and started; a backup sync pushes its first commit. ' +
      'The call succeeds even when that first run fails: check lastSyncStatus and lastSyncError in the answer. Later runs: git_sync_run, or the schedule with auto_sync.',
    kind: 'write',
    input: {
      ...environmentArg,
      name: z.string().describe('Name of the sync.'),
      repository_id: z.string().describe('Git repository id, from git_repository_list.'),
      ...syncFields,
      branch: z.string().describe('Branch to sync.'),
      compose_path: z.string().describe('Path of the compose file inside the repository, for example "stacks/web/compose.yaml".'),
      mode: z.enum(['deploy', 'backup', 'bidirectional']).optional().describe('Direction of the sync; "deploy" when omitted. Cannot be changed later.'),
      project_id: z.string().optional().describe('Existing project to attach the sync to (required for backup). Cannot be changed later.'),
      backup_directory: z.string().optional().describe('Backup and bidirectional syncs: directory in the repository to push to. Cannot be changed later.'),
      target_type: z.enum(['project', 'swarm_stack']).optional().describe('What the sync deploys; "project" when omitted.'),
    },
    run: (ctx, args) => ctx.client.request('POST', `${env(ctx, args)}/gitops/syncs`, { body: syncBody(args), timeoutMs: 15 * 60_000 }),
  }),
  tool({
    name: 'git_sync_update',
    title: 'Update git sync',
    description: 'Change a git sync. Only the fields given are changed. To pause scheduled runs set auto_sync to false. The mode, the project and the backup directory cannot be changed: delete and recreate the sync.',
    kind: 'write',
    input: {
      ...environmentArg,
      sync_id: syncId,
      name: z.string().optional(),
      repository_id: z.string().optional().describe('Git repository id, from git_repository_list.'),
      ...syncFields,
    },
    run: (ctx, args) => ctx.client.request('PATCH', syncPath(ctx, args), { body: syncBody(args) }),
  }),
  tool({
    name: 'git_sync_delete',
    title: 'Delete git sync',
    description:
      'Delete a git sync. The project it deployed stays unless remove_project is true: then the project is deleted after the sync, with its containers and files; its volumes are kept unless remove_volumes is true. ' +
      'The answer says for each of the two whether it was deleted.',
    kind: 'destructive',
    input: {
      ...environmentArg,
      sync_id: syncId,
      remove_project: z.boolean().default(false).describe('Also delete the project (or swarm stack) the sync deployed. Default false.'),
      remove_volumes: z.boolean().default(false).describe('With remove_project: also delete the volumes of the project. Their data is lost. Default false.'),
    },
    run: async (ctx, args) => {
      // Arcane's own flag (removeStack) only removes a swarm stack. A compose project is deleted here, after the sync.
      let sync: SyncRow = {};
      if (args.remove_project) sync = ((await ctx.client.request('GET', syncPath(ctx, args))) as Answer<SyncRow> | null)?.data ?? {};
      const swarm = sync.targetType === 'swarm_stack';
      const answer = (await ctx.client.request('DELETE', syncPath(ctx, args), { query: { removeStack: (args.remove_project && swarm) || undefined } })) as Answer<{ message?: string }> | null;
      if (!args.remove_project || swarm) return answer;

      const result: Record<string, unknown> = { sync_deleted: true, message: answer?.data?.message, project_id: sync.projectId ?? null, project_name: sync.projectName ?? null };
      if (!sync.projectId) return { ...result, project_deleted: false, project_error: 'The sync had no project, so there was nothing more to delete.' };
      try {
        await ctx.client.request('DELETE', `${env(ctx, args)}/projects/${seg(sync.projectId)}`, { body: { removeFiles: true, removeVolumes: args.remove_volumes }, timeoutMs: 10 * 60_000 });
        return { ...result, project_deleted: true };
      } catch (error) {
        return {
          ...result,
          project_deleted: false,
          project_error: error instanceof ArcaneError ? error.message : String(error),
          next: `The sync is deleted and the project is still there. ${PROJECT_DELETE_HINT} Then delete it with project_delete, project_id ${sync.projectId}.`,
        };
      }
    },
  }),
  tool({
    name: 'git_sync_run',
    title: 'Run git sync',
    description: 'Run a git sync now instead of waiting for its schedule. Depending on its redeploy policy the containers of the project are recreated. Can take minutes.',
    kind: 'write',
    input: {
      ...environmentArg,
      sync_id: syncId,
      changed_files_only: z.boolean().default(false).describe('Skip the run when no synced file changed since the last successful run.'),
    },
    run: (ctx, args) =>
      ctx.client.request('POST', syncPath(ctx, args), { query: { action: 'sync', changedFilesOnly: args.changed_files_only || undefined }, timeoutMs: 15 * 60_000 }),
  }),
  tool({
    name: 'git_sync_status',
    title: 'Get git sync status',
    description: 'Get the status of a git sync: last run, commit, error, next scheduled run, and optionally whether the project drifted from the repository.',
    kind: 'read',
    input: { ...environmentArg, sync_id: syncId, check_drift: z.boolean().default(false).describe('Also compare the project with the repository.') },
    run: (ctx, args) => ctx.client.request('GET', `${syncPath(ctx, args)}/status`, { query: { checkDrift: args.check_drift || undefined } }),
  }),
  tool({
    name: 'git_sync_files',
    title: 'Browse git sync files',
    description: 'List the files of the repository branch a git sync uses, at a path.',
    kind: 'read',
    input: { ...environmentArg, sync_id: syncId, path: z.string().optional().describe('Directory inside the repository; the root when omitted.') },
    run: (ctx, args) => ctx.client.request('GET', `${syncPath(ctx, args)}/files`, { query: { path: args.path } }),
  }),
  tool({
    name: 'git_sync_backup_preview',
    title: 'Preview git sync backup',
    description: 'Show what the next run of a backup or bidirectional git sync would push to the repository and pull from it, without changing anything.',
    kind: 'read',
    input: { ...environmentArg, sync_id: syncId },
    run: (ctx, args) => ctx.client.request('GET', `${syncPath(ctx, args)}/backup/preview`),
  }),
  tool({
    name: 'git_sync_backup_history',
    title: 'Get git sync backup history',
    description: 'List the commits a backup or bidirectional git sync pushed, or show one of them when commit is given.',
    kind: 'read',
    input: {
      ...environmentArg,
      sync_id: syncId,
      commit: z.string().optional().describe('Commit hash from the history, to see that one revision.'),
      limit: z.number().int().min(1).max(200).optional().describe('Number of commits to list.'),
    },
    run: (ctx, args) =>
      args.commit
        ? ctx.client.request('GET', `${syncPath(ctx, args)}/backup/history/${seg(args.commit)}`)
        : ctx.client.request('GET', `${syncPath(ctx, args)}/backup/history`, { query: { limit: args.limit } }),
  }),
  tool({
    name: 'git_sync_backup_resolve',
    title: 'Resolve git sync backup conflict',
    description:
      'Resolve a conflict of a backup or bidirectional git sync by choosing a side, then run the sync. use_arcane pushes the project files over the repository; use_repository overwrites the project files with the repository (bidirectional only).',
    kind: 'destructive',
    input: { ...environmentArg, sync_id: syncId, strategy: z.enum(['use_arcane', 'use_repository']) },
    run: (ctx, args) => ctx.client.request('POST', `${syncPath(ctx, args)}/backup/resolve`, { body: { strategy: args.strategy }, timeoutMs: 15 * 60_000 }),
  }),
  tool({
    name: 'git_sync_import',
    title: 'Import git syncs',
    description: 'Create several deploy syncs in one call. Each entry names a git repository that already exists in Arcane, by its name. Arcane runs every new sync once, right away; check lastSyncStatus of each afterwards with git_sync_list.',
    kind: 'write',
    input: {
      ...environmentArg,
      syncs: z
        .array(
          z.strictObject({
            syncName: z.string().describe('Name of the sync.'),
            gitRepo: z.string().describe('Name of a git repository that exists in Arcane (git_repository_list), not its URL.'),
            branch: z.string().describe('Branch to sync.'),
            dockerComposePath: z.string().describe('Path of the compose file inside the repository.'),
            projectName: z.string().optional().describe('Name of the project the sync deploys; the sync name when omitted.'),
            autoSync: z.boolean().default(false).describe('Run the sync on a schedule. Default false.'),
            syncInterval: z.number().int().min(1).default(60).describe('Minutes between scheduled runs. Default 60.'),
            syncDirectory: z.boolean().optional().describe('Sync the whole directory of the compose file.'),
            redeployPolicy: z.enum(['running', 'always', 'never']).optional().describe('When a run redeploys the project; "running" when omitted.'),
            pullImageAfterSync: z.boolean().optional().describe('Pull images after a run that changed files.'),
            preDeployScriptPath: z.string().optional(),
            preDeployRunnerImage: z.string().optional(),
            preDeployNetworkMode: z.string().optional(),
            preDeployExtraMounts: z.string().optional(),
            preDeployEnv: z.string().optional(),
            preDeployTimeoutSec: z.number().int().min(1).optional(),
            maxSyncFiles: z.number().int().min(0).optional(),
            maxSyncTotalSize: z.number().int().min(0).optional(),
            maxSyncBinarySize: z.number().int().min(0).optional(),
          }),
        )
        .min(1)
        .describe('One entry per sync, with Arcane\'s field names.'),
    },
    run: (ctx, args) => ctx.client.request('POST', `${env(ctx, args)}/gitops/syncs/import`, { body: args.syncs, timeoutMs: 15 * 60_000 }),
  }),
];
