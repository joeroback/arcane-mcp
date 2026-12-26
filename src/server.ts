import { readFileSync } from 'node:fs';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { ArcaneClient } from './client.js';
import { hasMaskedValue, maskResponse, maskText } from './env.js';
import { LogTail, MAX_RESULT_CHARS, Progress, TailBuffer } from './stream.js';
import { apiTools } from './tools/api.js';
import type { Context, Tool } from './tools/define.js';
import { containerTools, imageTools, networkTools, volumeTools } from './tools/docker.js';
import { environmentTools } from './tools/environments.js';
import { gitTools } from './tools/git.js';
import { projectTools } from './tools/projects.js';

/** The version of the package, read from package.json so that it is stated in one place. */
export const VERSION: string = (JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }).version;

export const allTools: Tool[] = [...gitTools, ...environmentTools, ...projectTools, ...containerTools, ...imageTools, ...volumeTools, ...networkTools, ...apiTools];

export interface ServerOptions {
  url: string;
  apiKey: string;
  defaultEnvironment?: string;
  /** Offer only the tools that read. */
  readOnly?: boolean;
  /** Ordinary answers of Arcane with more bytes than this are refused. */
  maxResponseBytes?: number;
}

export function createServer(options: ServerOptions): McpServer {
  const client = new ArcaneClient(options.url, options.apiKey, { maxResponseBytes: options.maxResponseBytes });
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
      async (args: unknown, { signal }) => {
        try {
          // A value that was masked on the way out must not come back in as the real one.
          if (tool.kind !== 'read' && hasMaskedValue(args)) {
            throw new Error('The arguments contain a masked value (********). Read the real content first with show_env_values: true, then send that.');
          }
          // The requests of a call end when the client cancels it.
          const ctx: Context = { client: client.withSignal(signal), defaultEnvironment: options.defaultEnvironment ?? '0' };
          const result = await tool.run(ctx, args);
          const showEnv = (args as { show_env_values?: boolean } | undefined)?.show_env_values === true;
          return { content: [{ type: 'text' as const, text: render(result, showEnv) }], ...(result instanceof Progress && result.failure !== undefined ? { isError: true } : {}) };
        } catch (error) {
          return { content: [{ type: 'text' as const, text: maskText(error instanceof Error ? error.message : String(error)) }], isError: true };
        }
      },
    );
  }
  return server;
}

function render(result: unknown, showEnv: boolean): string {
  if (result instanceof LogTail) return renderLog(result, showEnv);
  if (result instanceof Progress) return renderProgress(result, showEnv);
  const shown = showEnv ? result : mask(result);
  const text = typeof shown === 'string' ? shown : JSON.stringify(shown ?? { ok: true });
  if (text.length <= MAX_RESULT_CHARS) return text;
  return `${text.slice(0, MAX_RESULT_CHARS)}\n… (cut: the result has ${text.length} characters; narrow it with search, limit or offset)`;
}

const mask = (value: unknown): unknown => (typeof value === 'string' ? maskText(value) : maskResponse(value));

/** Masking can make text longer, so the end is taken once more after it. */
function fit(entries: string[], omitted: number): { entries: string[]; omitted: number } {
  const buffer = new TailBuffer<string>(MAX_RESULT_CHARS);
  for (const entry of entries) buffer.push(entry, entry.length + 1);
  return { entries: buffer.values(), omitted: omitted + buffer.omitted };
}

function renderLog(log: LogTail, showEnv: boolean): string {
  const text = log.lines.join('\n');
  const { entries, omitted } = fit((showEnv ? text : maskText(text)).split('\n'), log.omitted);
  return `${omitted > 0 ? `… (cut: ${omitted} earlier lines left out; ask for a smaller tail)\n` : ''}${entries.join('\n')}`;
}

/** The events as a JSON array; its first entry says so when earlier events were left out. */
function renderProgress(progress: Progress, showEnv: boolean): string {
  const { entries, omitted } = fit(progress.events.map((event) => JSON.stringify(showEnv ? event : mask(event))), progress.omitted);
  if (omitted > 0) entries.unshift(JSON.stringify({ truncated: true, omitted_events: omitted }));
  return `${progress.failure === undefined ? '' : `${progress.failure}\n`}[${entries.join(',')}]`;
}
