import { z } from 'zod';
import { body, compact, env, environmentArg, listArgs, listQuery, seg, showEnvArg, tool, verboseArg, type Tool } from './define.js';

// Containers, images, volumes and networks of one environment.

const containerId = z.string().describe('Container id or name, from container_list.');
const labels = z.record(z.string(), z.string()).optional().describe('Labels as key/value pairs.');

export const containerTools: Tool[] = [
  tool({
    name: 'container_list',
    title: 'List containers',
    description: 'List the containers of an environment with image, state and ports.',
    kind: 'read',
    input: { ...environmentArg, ...listArgs, status: z.string().optional().describe('Only containers in this state, for example "running" or "exited".'), ...verboseArg },
    run: async (ctx, args) =>
      compact(await ctx.client.request('GET', `${env(ctx, args)}/containers`, { query: { ...listQuery(args), status: args.status } }), args.verbose, (c) => ({
        id: c.id, name: c.names?.[0]?.replace(/^\//, ''), image: c.image, state: c.state, status: c.status,
        ports: c.ports?.filter((p: any) => p.publicPort).map((p: any) => `${p.publicPort}->${p.privatePort}/${p.type}`),
        project: c.labels?.['com.docker.compose.project'], hasUpdate: c.updateInfo?.hasUpdate,
      })),
  }),
  tool({
    name: 'container_get',
    title: 'Get container',
    description: 'Get the details of one container: configuration, state, mounts, networks. Credential-named environment variables are masked unless show_env_values is true.',
    kind: 'read',
    input: { ...environmentArg, container_id: containerId, ...showEnvArg },
    run: (ctx, args) => ctx.client.request('GET', `${env(ctx, args)}/containers/${seg(args.container_id)}`),
  }),
  tool({
    name: 'container_logs',
    title: 'Get container logs',
    description: 'Get the last lines of the logs of a container. NAME=value pairs with a credential name and passwords inside URLs are masked unless show_env_values is true; anything else a workload prints is returned as it is.',
    kind: 'read',
    input: { ...environmentArg, container_id: containerId, tail: z.number().int().min(1).max(2000).default(200).describe('Number of lines from the end (default 200).'), ...showEnvArg },
    run: async (ctx, args) => {
      const logs = await ctx.client.request('GET', `${env(ctx, args)}/containers/${seg(args.container_id)}/logs/download`);
      const text = typeof logs === 'string' ? logs : JSON.stringify(logs ?? '');
      return text.split('\n').slice(-args.tail).join('\n');
    },
  }),
  tool({
    name: 'container_action',
    title: 'Start, stop or restart container',
    description: 'Start, stop, restart, kill, pause or unpause a container.',
    kind: 'write',
    input: { ...environmentArg, container_id: containerId, action: z.enum(['start', 'stop', 'restart', 'kill', 'pause', 'unpause']) },
    run: (ctx, args) => ctx.client.request('POST', `${env(ctx, args)}/containers/${seg(args.container_id)}`, { query: { action: args.action } }),
  }),
  tool({
    name: 'container_delete',
    title: 'Delete container',
    description: 'Remove a container. This cannot be undone.',
    kind: 'destructive',
    input: {
      ...environmentArg,
      container_id: containerId,
      force: z.boolean().default(false).describe('Remove it even when it is running.'),
      remove_volumes: z.boolean().default(false).describe('Also remove its anonymous volumes.'),
    },
    run: (ctx, args) =>
      ctx.client.request('DELETE', `${env(ctx, args)}/containers/${seg(args.container_id)}`, { query: { force: args.force || undefined, volumes: args.remove_volumes || undefined } }),
  }),
];

export const imageTools: Tool[] = [
  tool({
    name: 'image_list',
    title: 'List images',
    description: 'List the images of an environment.',
    kind: 'read',
    input: { ...environmentArg, ...listArgs, ...verboseArg },
    run: async (ctx, args) =>
      compact(await ctx.client.request('GET', `${env(ctx, args)}/images`, { query: listQuery(args) }), args.verbose, (i) => ({
        id: i.id, repo: i.repo, tag: i.tag, size: i.size, inUse: i.inUse, hasUpdate: i.updateInfo?.hasUpdate,
      })),
  }),
  tool({
    name: 'image_get',
    title: 'Get image',
    description: 'Get the details of one image.',
    kind: 'read',
    input: { ...environmentArg, image_id: z.string().describe('Image id, from image_list.') },
    run: (ctx, args) => ctx.client.request('GET', `${env(ctx, args)}/images/${seg(args.image_id)}`),
  }),
  tool({
    name: 'image_pull',
    title: 'Pull image',
    description: 'Pull an image from its registry. Returns the tail of the progress output. Can take minutes.',
    kind: 'write',
    input: {
      ...environmentArg,
      image: z.string().describe('Image name without tag, for example "nginx" or "ghcr.io/owner/app".'),
      tag: z.string().default('latest').describe('Tag to pull (default "latest").'),
    },
    run: (ctx, args) => ctx.client.request('POST', `${env(ctx, args)}/images/pull`, { body: { imageName: args.image, tag: args.tag }, timeoutMs: 15 * 60_000 }),
  }),
  tool({
    name: 'image_delete',
    title: 'Delete image',
    description: 'Remove an image.',
    kind: 'destructive',
    input: { ...environmentArg, image_id: z.string().describe('Image id, from image_list.'), force: z.boolean().default(false).describe('Remove it even when containers use it.') },
    run: (ctx, args) => ctx.client.request('DELETE', `${env(ctx, args)}/images/${seg(args.image_id)}`, { query: { force: args.force || undefined } }),
  }),
  tool({
    name: 'image_prune',
    title: 'Prune images',
    description: 'Remove unused images to free disk space.',
    kind: 'destructive',
    input: { ...environmentArg, dangling_only: z.boolean().default(true).describe('Only untagged images (default). False removes every image no container uses.') },
    run: (ctx, args) => ctx.client.request('POST', `${env(ctx, args)}/images/prune`, { body: { dangling: args.dangling_only } }),
  }),
];

export const volumeTools: Tool[] = [
  tool({
    name: 'volume_list',
    title: 'List volumes',
    description: 'List the volumes of an environment.',
    kind: 'read',
    input: { ...environmentArg, ...listArgs, ...verboseArg },
    run: async (ctx, args) =>
      compact(await ctx.client.request('GET', `${env(ctx, args)}/volumes`, { query: listQuery(args) }), args.verbose, (v) => ({
        name: v.name, driver: v.driver, inUse: v.inUse, size: v.size, createdAt: v.createdAt,
      })),
  }),
  tool({
    name: 'volume_get',
    title: 'Get volume',
    description: 'Get the details of one volume.',
    kind: 'read',
    input: { ...environmentArg, volume_name: z.string().describe('Volume name, from volume_list.') },
    run: (ctx, args) => ctx.client.request('GET', `${env(ctx, args)}/volumes/${seg(args.volume_name)}`),
  }),
  tool({
    name: 'volume_create',
    title: 'Create volume',
    description: 'Create a volume.',
    kind: 'write',
    input: {
      ...environmentArg,
      name: z.string().describe('Volume name.'),
      driver: z.string().optional().describe('Volume driver; "local" when omitted.'),
      labels,
      options: z.record(z.string(), z.string()).optional().describe('Driver options as key/value pairs.'),
    },
    run: (ctx, args) => ctx.client.request('POST', `${env(ctx, args)}/volumes`, { body: body({ name: args.name, driver: args.driver, labels: args.labels, options: args.options }) }),
  }),
  tool({
    name: 'volume_delete',
    title: 'Delete volume',
    description: 'Delete a volume and the data in it. This cannot be undone.',
    kind: 'destructive',
    input: { ...environmentArg, volume_name: z.string().describe('Volume name, from volume_list.'), force: z.boolean().default(false) },
    run: (ctx, args) => ctx.client.request('DELETE', `${env(ctx, args)}/volumes/${seg(args.volume_name)}`, { query: { force: args.force || undefined } }),
  }),
  tool({
    name: 'volume_prune',
    title: 'Prune volumes',
    description: 'Delete every volume no container uses, with the data in them. This cannot be undone.',
    kind: 'destructive',
    input: { ...environmentArg },
    run: (ctx, args) => ctx.client.request('POST', `${env(ctx, args)}/volumes/prune`),
  }),
];

export const networkTools: Tool[] = [
  tool({
    name: 'network_list',
    title: 'List networks',
    description: 'List the networks of an environment.',
    kind: 'read',
    input: { ...environmentArg, ...listArgs, ...verboseArg },
    run: async (ctx, args) =>
      compact(await ctx.client.request('GET', `${env(ctx, args)}/networks`, { query: listQuery(args) }), args.verbose, (n) => ({
        id: n.id, name: n.name, driver: n.driver, scope: n.scope, inUse: n.inUse, isDefault: n.isDefault || undefined,
      })),
  }),
  tool({
    name: 'network_get',
    title: 'Get network',
    description: 'Get the details of one network, including the containers attached to it.',
    kind: 'read',
    input: { ...environmentArg, network_id: z.string().describe('Network id, from network_list.') },
    run: (ctx, args) => ctx.client.request('GET', `${env(ctx, args)}/networks/${seg(args.network_id)}`),
  }),
  tool({
    name: 'network_create',
    title: 'Create network',
    description: 'Create a network.',
    kind: 'write',
    input: {
      ...environmentArg,
      name: z.string().describe('Network name.'),
      driver: z.string().optional().describe('Network driver; "bridge" when omitted.'),
      internal: z.boolean().optional().describe('No access to outside networks.'),
      attachable: z.boolean().optional(),
      labels,
    },
    run: (ctx, args) =>
      ctx.client.request('POST', `${env(ctx, args)}/networks`, {
        body: { name: args.name, options: body({ driver: args.driver, internal: args.internal, attachable: args.attachable, labels: args.labels }) },
      }),
  }),
  tool({
    name: 'network_delete',
    title: 'Delete network',
    description: 'Delete a network.',
    kind: 'destructive',
    input: { ...environmentArg, network_id: z.string().describe('Network id, from network_list.') },
    run: (ctx, args) => ctx.client.request('DELETE', `${env(ctx, args)}/networks/${seg(args.network_id)}`),
  }),
  tool({
    name: 'network_prune',
    title: 'Prune networks',
    description: 'Delete every network no container uses.',
    kind: 'destructive',
    input: { ...environmentArg },
    run: (ctx, args) => ctx.client.request('POST', `${env(ctx, args)}/networks/prune`),
  }),
];
