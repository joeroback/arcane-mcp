import { readFileSync } from 'node:fs';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { ArcaneClient } from './client.js';
import { hasMaskedValue, maskResponse, maskText } from './env.js';
import { apiTools } from './tools/api.js';
import type { Context, Tool } from './tools/define.js';
import { containerTools, imageTools, networkTools, volumeTools } from './tools/docker.js';
import { environmentTools } from './tools/environments.js';
import { gitTools } from './tools/git.js';
import { projectTools } from './tools/projects.js';

/** The version of the package, read from package.json so that it is stated in one place. */
export const VERSION: string = (JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }).version;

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
          // A value that was masked on the way out must not come back in as the real one.
          if (tool.kind !== 'read' && hasMaskedValue(args)) {
            throw new Error('The arguments contain a masked value (********). Read the real content first with show_env_values: true, then send that.');
          }
          const result = await tool.run(ctx, args);
          const showEnv = (args as { show_env_values?: boolean } | undefined)?.show_env_values === true;
          return { content: [{ type: 'text' as const, text: render(showEnv ? result : typeof result === 'string' ? maskText(result) : maskResponse(result)) }] };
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
