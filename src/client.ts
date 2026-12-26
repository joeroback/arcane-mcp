// A small HTTP client for the Arcane REST API.
import { maskResponse, maskText } from './env.js';
import { LineSplitter, LogTail, MAX_RESULT_CHARS, Progress, TailBuffer, markCut } from './stream.js';

export type Query = Record<string, string | number | boolean | undefined | null>;

export interface RequestOptions {
  query?: Query;
  /** Sent as JSON. */
  body?: unknown;
  /** Sent as multipart/form-data; every value is a text field. */
  form?: Record<string, string>;
  timeoutMs?: number;
  /** Read the answer as a progress stream, whatever its content type says. */
  stream?: boolean;
}

export interface ClientOptions {
  /** Ordinary answers with more bytes than this are refused. Logs and progress streams are read in bounded memory instead. */
  maxResponseBytes?: number;
  /** Aborts every request of this client. */
  signal?: AbortSignal;
}

export class ArcaneError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'ArcaneError';
  }
}

const DEFAULT_TIMEOUT_MS = 120_000;
export const DEFAULT_MAX_RESPONSE_BYTES = 10 * 1024 * 1024;
/** Enough of an error answer to read its message. */
const MAX_ERROR_BYTES = 64 * 1024;

export class ArcaneClient {
  private readonly base: string;

  constructor(
    private readonly url: string,
    private readonly apiKey: string,
    private readonly options: ClientOptions = {},
  ) {
    // Accept the address with or without a trailing slash or "/api".
    this.base = url.replace(/\/+$/, '').replace(/\/api$/, '') + '/api';
  }

  /** The same client, whose requests end when the signal does. */
  withSignal(signal: AbortSignal): ArcaneClient {
    return new ArcaneClient(this.url, this.apiKey, { ...this.options, signal });
  }

  /** The parsed JSON, the text of any other answer, or a Progress when Arcane streams one. */
  async request(method: string, path: string, options: RequestOptions = {}): Promise<unknown> {
    const response = await this.send(method, path, options);
    const contentType = response.headers.get('content-type') ?? '';
    // Arcane streams progress as application/x-json-stream.
    if (options.stream || /json-stream|ndjson/.test(contentType)) return this.readProgress(response);

    const limit = this.options.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES;
    const { text, complete } = await this.readText(response, limit);
    if (!complete) {
      const done = method === 'GET' ? '' : ' The request itself was carried out.';
      throw new ArcaneError(response.status, `The answer of Arcane has more than ${limit} bytes.${done} Narrow it with search, limit or offset, or raise ARCANE_MAX_RESPONSE_BYTES.`);
    }
    return parse(text, contentType);
  }

  /** The last lines of a text download, exactly as they are. The whole text is read, but only its end is held in memory. */
  async tail(path: string, lines: number): Promise<LogTail> {
    const response = await this.send('GET', path, {});
    const buffer = new TailBuffer<string>(MAX_RESULT_CHARS, lines);
    await this.readLines(response, (line) => buffer.push(line, line.length + 1));
    const kept = buffer.values();
    // The terminator of the last line may be CRLF.
    if (kept.length > 0) kept.push(kept.pop()!.replace(/\r$/, ''));
    return new LogTail(kept, buffer.omitted);
  }

  /** Sends a request and returns the answer with its body unread, once Arcane accepted it. */
  private async send(method: string, path: string, options: RequestOptions): Promise<Response> {
    const url = new URL(this.base + path);
    for (const [name, value] of Object.entries(options.query ?? {})) {
      if (value !== undefined && value !== null && value !== '') url.searchParams.set(name, String(value));
    }

    const headers: Record<string, string> = { 'X-API-Key': this.apiKey, Accept: 'application/json' };
    let body: BodyInit | undefined;
    if (options.form) {
      const form = new FormData();
      for (const [name, value] of Object.entries(options.form)) form.set(name, value);
      body = form;
    } else if (options.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(options.body);
    }

    const timeout = AbortSignal.timeout(options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    const signal = this.options.signal ? AbortSignal.any([timeout, this.options.signal]) : timeout;
    let response: Response;
    try {
      // fetch would send the API key along to wherever a redirect points.
      response = await fetch(url, { method, headers, body, signal, redirect: 'manual' });
    } catch (error) {
      throw new ArcaneError(0, `Could not reach Arcane at ${this.base}: ${reasonOf(error)}`);
    }
    if (response.ok) return response;

    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel();
      throw new ArcaneError(response.status, `${this.base} answered with a redirect${redirectTarget(response, url)}. Redirects are not followed, so that the API key goes nowhere else; set ARCANE_URL to the final address of Arcane.`);
    }
    const { text } = await this.readText(response, MAX_ERROR_BYTES);
    throw new ArcaneError(response.status, `Arcane answered ${response.status} ${response.statusText}: ${errorText(parse(text, response.headers.get('content-type') ?? ''))}`);
  }

  /** The text of an answer, up to a number of bytes. */
  private async readText(response: Response, maxBytes: number): Promise<{ text: string; complete: boolean }> {
    const chunks: Uint8Array[] = [];
    let size = 0;
    await this.readChunks(response, (chunk) => {
      const room = maxBytes - size;
      size += chunk.length;
      chunks.push(chunk.length > room ? chunk.subarray(0, room) : chunk);
      return size <= maxBytes;
    });
    return { text: new TextDecoder().decode(Buffer.concat(chunks)), complete: size <= maxBytes };
  }

  private async readLines(response: Response, onLine: (line: string, dropped: number) => void): Promise<void> {
    const decoder = new TextDecoder();
    const splitter = new LineSplitter((line, dropped) => onLine(markCut(line, dropped), dropped));
    await this.readChunks(response, (chunk) => {
      splitter.push(decoder.decode(chunk, { stream: true }));
      return true;
    });
    splitter.push(decoder.decode());
    splitter.end();
  }

  /** Hands over the body piece by piece, until it ends or onChunk returns false. */
  private async readChunks(response: Response, onChunk: (chunk: Uint8Array) => boolean): Promise<void> {
    if (!response.body) return;
    try {
      // Leaving the loop cancels the rest of the body.
      for await (const chunk of response.body) if (!onChunk(chunk)) return;
    } catch (error) {
      throw new ArcaneError(0, `The answer of Arcane broke off: ${reasonOf(error)}`);
    }
  }

  /**
   * One JSON event per line. Arcane ends the stream with {"done":true}, or with {"error":"..."}
   * when the operation failed; the status is 200 either way.
   */
  private async readProgress(response: Response): Promise<Progress> {
    const buffer = new TailBuffer<unknown>(MAX_RESULT_CHARS);
    let failure: string | undefined;
    let done = false;
    await this.readLines(response, (line, dropped) => {
      if (line.trim() === '') return;
      let event: unknown = line;
      try {
        event = JSON.parse(line);
      } catch {
        // Not an event: keep the line as text.
      }
      buffer.push(event, line.length + 1);
      if (event && typeof event === 'object') {
        const { error, done: finished } = event as { error?: unknown; done?: unknown };
        if (typeof error === 'string' && error !== '') failure = error;
        if (finished === true) done = true;
      } else if (dropped > 0 && /^[^{]*\{\s*"error"\s*:/.test(line)) failure = line;
    });
    if (failure !== undefined) failure = `Arcane reported a failure: ${maskText(failure).slice(0, 1500)}`;
    else if (!done) failure = 'The progress stream ended before Arcane reported a result. The operation may have failed or may still be running: check its state before repeating it.';
    return new Progress(buffer.values(), buffer.omitted, failure);
  }
}

function reasonOf(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  return error.cause instanceof Error ? error.cause.message : error.message;
}

/** Where a redirect points, without a query, which could carry a token. */
function redirectTarget(response: Response, from: URL): string {
  const location = response.headers.get('location');
  if (!location || !URL.canParse(location, from)) return '';
  const target = new URL(location, from);
  return ` to ${target.origin}${target.pathname}`;
}

/** JSON when the body is JSON, otherwise the text. */
function parse(text: string, contentType: string): unknown {
  if (text === '') return null;
  if (!contentType.includes('json')) return text;
  try {
    return withoutSchema(JSON.parse(text));
  } catch {
    return text;
  }
}

function withoutSchema(value: unknown): unknown {
  if (value && typeof value === 'object' && !Array.isArray(value) && '$schema' in value) {
    const { $schema: _dropped, ...rest } = value as Record<string, unknown>;
    return rest;
  }
  return value;
}

/** The message of an error answer. Credentials are masked before it is shortened: half a pair could no longer be recognized. */
function errorText(body: unknown): string {
  if (typeof body === 'string') return maskText(body).slice(0, 1000);
  if (body && typeof body === 'object') {
    const fields = body as Record<string, unknown>;
    const nested = fields.data && typeof fields.data === 'object' ? (fields.data as Record<string, unknown>) : {};
    // Arcane lists what failed validation under "errors": where and why.
    const details = Array.isArray(fields.errors)
      ? fields.errors
          .map((entry) => (entry && typeof entry === 'object' ? (entry as Record<string, unknown>) : {}))
          .map((entry) => [entry.location, entry.message].filter((part) => typeof part === 'string' && part !== '').join(': '))
          .filter((line) => line !== '')
      : [];
    for (const candidate of [fields.detail, fields.error, fields.message, nested.error, nested.message, fields.title]) {
      if (typeof candidate === 'string' && candidate !== '') return maskText([candidate, ...details].join('; ')).slice(0, 1500);
    }
    return maskText(JSON.stringify(maskResponse(body))).slice(0, 1000);
  }
  return 'no details';
}
