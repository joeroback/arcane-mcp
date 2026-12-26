// A small HTTP client for the Arcane REST API.

export type Query = Record<string, string | number | boolean | undefined | null>;

export interface RequestOptions {
  query?: Query;
  /** Sent as JSON. */
  body?: unknown;
  /** Sent as multipart/form-data; every value is a text field. */
  form?: Record<string, string>;
  timeoutMs?: number;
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

export class ArcaneClient {
  private readonly base: string;

  constructor(
    url: string,
    private readonly apiKey: string,
  ) {
    // Accept the address with or without a trailing slash or "/api".
    this.base = url.replace(/\/+$/, '').replace(/\/api$/, '') + '/api';
  }

  async request(method: string, path: string, options: RequestOptions = {}): Promise<unknown> {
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

    let response: Response;
    let text: string;
    try {
      response = await fetch(url, { method, headers, body, signal: AbortSignal.timeout(options.timeoutMs ?? DEFAULT_TIMEOUT_MS) });
      text = await response.text();
    } catch (error) {
      const reason = error instanceof Error ? (error.cause instanceof Error ? error.cause.message : error.message) : String(error);
      throw new ArcaneError(0, `Could not reach Arcane at ${this.base}: ${reason}`);
    }

    const parsed = parse(text, response.headers.get('content-type') ?? '');
    if (!response.ok) throw new ArcaneError(response.status, `Arcane answered ${response.status} ${response.statusText}: ${errorText(parsed)}`);
    return parsed;
  }
}

/** JSON when the body is JSON; a list of events for a line-delimited stream; otherwise the text. */
function parse(text: string, contentType: string): unknown {
  if (text === '') return null;
  if (contentType.includes('json') && !contentType.includes('ndjson')) {
    try {
      return withoutSchema(JSON.parse(text));
    } catch {
      return text;
    }
  }
  const lines = text.split('\n').filter((line) => line.trim() !== '');
  const events = lines.map((line) => {
    try {
      return JSON.parse(line) as unknown;
    } catch {
      return undefined;
    }
  });
  return events.length > 0 && events.every((event) => event !== undefined) ? events : text;
}

function withoutSchema(value: unknown): unknown {
  if (value && typeof value === 'object' && !Array.isArray(value) && '$schema' in value) {
    const { $schema: _dropped, ...rest } = value as Record<string, unknown>;
    return rest;
  }
  return value;
}

function errorText(body: unknown): string {
  if (typeof body === 'string') return body.slice(0, 1000);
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
      if (typeof candidate === 'string' && candidate !== '') return [candidate, ...details].join('; ').slice(0, 1500);
    }
    return JSON.stringify(body).slice(0, 1000);
  }
  return 'no details';
}
