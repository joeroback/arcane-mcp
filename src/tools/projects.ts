import { z } from 'zod';
import { ArcaneError } from '../client.js';
import type { Answer, ProjectRow } from '../types.js';
import { PROJECT_DELETE_HINT, body, compact, env, environmentArg, listArgs, listQuery, seg, showEnvArg, tool, verboseArg, type Tool } from './define.js';

// A project is a compose stack managed by Arcane.

const projectId = z.string().describe('Project id, from project_list.');
const path = (ctx: Parameters<Tool['run']>[0], args: { environment_id?: string; project_id: string }) => `${env(ctx, args)}/projects/${seg(args.project_id)}`;

export const projectTools: Tool[] = [
  tool({
    name: 'project_list',
    title: 'List projects',
    description: 'List the compose projects (stacks) of an environment: id, name, status, service counts, whether an update is available, and the git sync that manages each.',
    kind: 'read',
    input: { ...environmentArg, ...listArgs, status: z.string().optional().describe('Only projects with this status, for example "running" or "stopped".'), ...verboseArg },
    run: async (ctx, args) =>
      compact<ProjectRow>(await ctx.client.request('GET', `${env(ctx, args)}/projects`, { query: { ...listQuery(args), status: args.status } }), args.verbose, (p) => ({
        id: p.id, name: p.name, status: p.status, statusReason: p.statusReason, serviceCount: p.serviceCount, runningCount: p.runningCount,
        hasUpdate: p.updateInfo?.hasUpdate, gitSyncId: p.gitOpsManagedBy, gitSyncMode: p.gitOpsSyncMode, isArchived: p.isArchived || undefined,
      })),
  }),
  tool({
    name: 'project_get',
    title: 'Get project',
    description: 'Get one project: status, services, and the content of its compose and .env files. Credential-named values and passwords inside URLs are masked unless show_env_values is true; read with show_env_values before editing a file.',
    kind: 'read',
    input: { ...environmentArg, project_id: projectId, ...showEnvArg },
    run: async (ctx, args) => {
      // Arcane returns the project without its files; the content of the compose and .env files comes from a second endpoint.
      const project = (await ctx.client.request('GET', path(ctx, args))) as Answer<object> | null;
      const files = (await ctx.client.request('GET', `${path(ctx, args)}/compose`)) as Answer<object> | null;
      return { ...project, data: { ...(project?.data ?? {}), ...(files?.data ?? {}) } };
    },
  }),
  tool({
    name: 'project_create',
    title: 'Create project',
    description: 'Create a compose project from compose file content. It is not started: use project_deploy. To deploy from a git repository use git_sync_create instead.',
    kind: 'write',
    input: {
      ...environmentArg,
      name: z.string().describe('Project name.'),
      compose_content: z.string().describe('Content of the compose file.'),
      env_content: z.string().optional().describe('Content of the .env file.'),
    },
    run: (ctx, args) =>
      ctx.client.request('POST', `${env(ctx, args)}/projects`, {
        form: {
          project: JSON.stringify(body({ name: args.name, composeContent: args.compose_content, envContent: args.env_content })),
          manifest: JSON.stringify({ fileChanges: [] }),
        },
      }),
  }),
  tool({
    name: 'project_update',
    title: 'Update project',
    description: 'Replace the compose file, the .env file or the name of a project. Only what is given changes. Running containers are not touched until project_deploy with action "redeploy".',
    kind: 'write',
    input: {
      ...environmentArg,
      project_id: projectId,
      name: z.string().optional().describe('New project name.'),
      compose_content: z.string().optional().describe('New content of the compose file.'),
      env_content: z.string().optional().describe('New content of the .env file.'),
      override_content: z.string().optional().describe('New content of the compose override file.'),
    },
    run: (ctx, args) =>
      ctx.client.request('PATCH', path(ctx, args), {
        body: body({ name: args.name, composeContent: args.compose_content, envContent: args.env_content, overrideContent: args.override_content }),
      }),
  }),
  tool({
    name: 'project_deploy',
    title: 'Deploy project',
    description: 'Bring a project up, redeploy it (recreate its containers) or pull its images. Returns the tail of the progress output, and an error when the deployment failed. Can take minutes.',
    kind: 'destructive',
    input: {
      ...environmentArg,
      project_id: projectId,
      action: z.enum(['up', 'redeploy', 'pull']).default('up').describe('up: start the project; redeploy: pull and recreate; pull: only pull images.'),
      pull_policy: z.string().optional().describe('Compose pull policy, for example "always" or "missing".'),
      force_recreate: z.boolean().optional().describe('Recreate containers even when nothing changed.'),
      remove_orphans: z.boolean().optional().describe('Remove containers of services that are no longer in the compose file.'),
    },
    run: (ctx, args) =>
      ctx.client.request('POST', `${path(ctx, args)}/deploy`, {
        query: { action: args.action },
        body: body({ pullPolicy: args.pull_policy, forceRecreate: args.force_recreate, removeOrphans: args.remove_orphans }),
        timeoutMs: 15 * 60_000,
        stream: true,
      }),
  }),
  tool({
    name: 'project_action',
    title: 'Stop, restart or archive project',
    description: 'Take a project down (stop and remove its containers), restart it, archive it or unarchive it.',
    kind: 'destructive',
    input: {
      ...environmentArg,
      project_id: projectId,
      action: z.enum(['down', 'restart', 'archive', 'unarchive']),
      services: z.string().optional().describe('Comma-separated service names, to act on some services only (restart).'),
    },
    run: (ctx, args) => ctx.client.request('POST', path(ctx, args), { query: { action: args.action, services: args.services }, timeoutMs: 10 * 60_000 }),
  }),
  tool({
    name: 'project_delete',
    title: 'Delete project',
    description: 'Destroy a project: its containers are removed, and optionally its files and volumes. This cannot be undone.',
    kind: 'destructive',
    input: {
      ...environmentArg,
      project_id: projectId,
      remove_files: z.boolean().default(false).describe('Also delete the project directory with its compose and .env files.'),
      remove_volumes: z.boolean().default(false).describe('Also delete the volumes of the project. Their data is lost.'),
    },
    run: async (ctx, args) => {
      try {
        return await ctx.client.request('DELETE', path(ctx, args), { body: { removeFiles: args.remove_files, removeVolumes: args.remove_volumes }, timeoutMs: 10 * 60_000 });
      } catch (error) {
        if (error instanceof ArcaneError && error.status >= 500) throw new ArcaneError(error.status, `${error.message}\n${PROJECT_DELETE_HINT} Then delete the project again.`);
        throw error;
      }
    },
  }),
];
