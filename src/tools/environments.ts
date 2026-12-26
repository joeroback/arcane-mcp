import { z } from 'zod';
import { listArgs, listQuery, seg, tool, type Tool } from './define.js';

export const environmentTools: Tool[] = [
  tool({
    name: 'environment_list',
    title: 'List environments',
    description: 'List the Arcane environments (Docker hosts). The local one has id "0". Other tools take an environment_id from this list.',
    kind: 'read',
    input: { ...listArgs },
    run: (ctx, args) => ctx.client.request('GET', '/agents', { query: listQuery(args) }),
  }),
  tool({
    name: 'environment_get',
    title: 'Get environment',
    description: 'Get one Arcane environment by id.',
    kind: 'read',
    input: { environment_id: z.string().describe('Environment id, from environment_list.') },
    run: (ctx, args) => ctx.client.request('GET', `/agents/${seg(args.environment_id)}`),
  }),
  tool({
    name: 'arcane_version',
    title: 'Get Arcane version',
    description: 'Get the version of the Arcane server. Also a quick check that the URL and API key work.',
    kind: 'read',
    input: {},
    run: (ctx) => ctx.client.request('GET', '/app/version'),
  }),
];
