import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { ArcaneClient } from './client.js';
import { apiTools } from './tools/api.js';
import type { Context, Tool } from './tools/define.js';
import { containerTools, imageTools, networkTools, volumeTools } from './tools/docker.js';
import { environmentTools } from './tools/environments.js';
import { gitTools } from './tools/git.js';
import { projectTools } from './tools/projects.js';

export const VERSION = '0.1.0';

export const allTools: Tool[] = [...gitTools, ...environmentTools, ...projectTools, ...containerTools, ...imageTools, ...volumeTools, ...networkTools, ...apiTools];

/** Results longer than this are cut, so that one large answer does not fill the conversation. */
const MAX_RESULT_CHARS = 100_000;

export interface ServerOptions {
  url: string;
  apiKey: string;
  defaultEnvironment?: string;
  /** Offer only the tools that read. */
  readOnly?: boolean;
}

export function createServer(options: ServerOptions): McpServer {
  const ctx: Context = { client: new ArcaneClient(options.url, options.apiKey), defaultEnvironment: options.defaultEnvironment ?? '0' };
  const server = new McpServer({ name: 'arcane-mcp', version: VERSION });

  for (const tool of allTools) {
    if (options.readOnly && tool.kind !== 'read') continue;
    server.registerTool(
      tool.name,
      {
        title: tool.title,
        description: tool.description,
        inputSchema: tool.input,
        annotations: { title: tool.title, readOnlyHint: tool.kind === 'read', destructiveHint: tool.kind === 'destructive', openWorldHint: true },
      },
      async (args: unknown) => {
        try {
          return { content: [{ type: 'text' as const, text: render(await tool.run(ctx, args)) }] };
        } catch (error) {
          return { content: [{ type: 'text' as const, text: error instanceof Error ? error.message : String(error) }], isError: true };
        }
      },
    );
  }
  return server;
}

function render(result: unknown): string {
  const text = typeof result === 'string' ? result : JSON.stringify(result ?? { ok: true });
  if (text.length <= MAX_RESULT_CHARS) return text;
  return `${text.slice(0, MAX_RESULT_CHARS)}\n… (cut: the result has ${text.length} characters; narrow it with search, limit or offset)`;
}
