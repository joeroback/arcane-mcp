// Masking of credentials in what the tools return.
//
// Arcane returns env files, container environments, compose files and logs as they are.
// A value is masked when the name of its variable says it is a credential, and the
// password inside a URL is masked wherever it stands. Nothing here judges the values.

export const MASK = '********';

/** Response fields that hold env file content: one NAME=value per line. */
const ENV_FILE_FIELDS = new Set(['envContent', 'preDeployEnv']);
/** Response fields that hold a container environment: a list of NAME=value, or a map. */
const ENV_LIST_FIELDS = new Set(['env', 'Env', 'environment']);
/** Response fields that hold compose file content. */
const COMPOSE_FIELDS = new Set(['composeContent', 'overrideContent']);

/** Response fields that hold a command line as a list of words. */
const COMMAND_FIELDS = new Set(['cmd', 'Cmd', 'entrypoint', 'Entrypoint', 'command', 'Command', 'args', 'Args', 'test', 'Test']);
/** Response fields that hold a message for a person, which may quote a command line or a setting. */
const MESSAGE_FIELD = /(error|message|reason|detail)$/i;
/** Response fields that hold labels: a map of name to value. */
const LABEL_FIELDS = new Set(['labels', 'Labels']);

/**
 * True when the name of a variable, a label or a flag says its value is a credential.
 * The name is read in segments (API_KEY, x.basicauth.password, --registry-token), so that
 * AUTHOR, BYPASS, KEYBOARD or MONKEY_COUNT are not taken for one.
 */
export function isSecretName(name: string): boolean {
  const upper = name.toUpperCase();
  if (/SECRET|CREDENTIAL|WEBHOOK|PASSW|PASSPHRASE|APIKEY/.test(upper)) return true;
  if (upper === 'AUTHORIZATION') return true;
  const segments = upper.split(/[^A-Z0-9]+/).filter(Boolean);
  const last = segments.at(-1) ?? '';
  // AUTH counts at the end of a name only (BASIC_AUTH, x.basicauth): GF_AUTH_ANONYMOUS_ENABLED and SSH_AUTH_SOCK are settings.
  if (/AUTH$/.test(last) || last === 'AUTHORIZATION') return true;
  return segments.some(
    (segment) =>
      /(KEY|KEYS|TOKEN|TOKENS|COOKIE|COOKIES)$/.test(segment) ||
      segment === 'DSN' ||
      (/PASS$/.test(segment) && segment !== 'BYPASS' && segment !== 'COMPASS') ||
      // DB_PWD is a password; PWD and OLDPWD are working directories.
      (/PWD$/.test(segment) && !/^(OLD)?PWD$/.test(upper)),
  );
}

/** A value that only points at a variable (${DB_PASS}, $DB_PASS) holds nothing to hide; one with a default does. */
function isReference(value: string): boolean {
  return /^["']?\$(\{[A-Za-z_][A-Za-z0-9_]*(:?\?[^}]*)?\}|[A-Za-z_][A-Za-z0-9_]*)["']?$/.test(value.trim());
}

/** A switch says nothing about a credential, whatever its name. */
function isSwitch(value: string): boolean {
  return /^["']?(true|false|yes|no|on|off)["']?$/i.test(value.trim());
}

/** ${NAME:-default} and ${NAME:+text}: the reference stays, the default is hidden. The text of ${NAME:?message} is an error message and stays readable. */
function maskDefault(value: string): string | null {
  const match = /^(["']?\$\{[A-Za-z_][A-Za-z0-9_]*:?[-+])(.*)(\}["']?)$/s.exec(value.trim());
  return match && match[2] !== '' ? `${match[1]}${MASK}${match[3]}` : null;
}

/**
 * The user and the password of a URL. Both may hold a raw @, as in
 * smtp://me@example.com:password@smtp.example.com, so the password runs up to the last @
 * before the host. After a user with an @, digits up to a delimiter are the port of
 * ssh://git@host:22 and not a password.
 */
const URL_PASSWORD = /(:\/\/[^\s:/@]*(?::|(?:@[^\s:/@?#"',;&<>]+)+:(?!\d{1,5}["',;?#&<>])))([^\s@/]+(?:@[^\s@/?#"',;&<>]+)*)(@)/g;

/** scheme://user:password@host -> scheme://user:********@host */
export function maskUrlPasswords(text: string): string {
  return text.replace(URL_PASSWORD, (whole, lead: string, password: string, at: string) => (isReference(password) ? whole : `${lead}${MASK}${at}`));
}

function maskValue(name: string, value: string): string {
  if (value.trim() === '' || isReference(value) || isSwitch(value)) return value;
  if (!isSecretName(name)) return maskUrlPasswords(value);
  return maskDefault(value) ?? MASK;
}

const ASSIGNMENT = /^(\s*(?:export\s+)?)([A-Za-z_][A-Za-z0-9_.-]*)(\s*=\s*)(.*)$/s;

/** One NAME=value entry. */
function maskAssignment(entry: string): string {
  const match = ASSIGNMENT.exec(entry);
  if (!match) return maskUrlPasswords(entry);
  const [, lead, name, equals, value] = match;
  return `${lead}${name}${equals}${maskValue(name!, value!)}`;
}

/** Applies a function to every line and leaves the line terminators, LF or CRLF, as they are. */
function mapLines(content: string, map: (line: string) => string): string {
  return content.replace(/[^\r\n]+/g, (line) => map(line));
}

export function maskEnvContent(content: string): string {
  return mapLines(content, maskAssignment);
}

const COMPOSE_LIST_ENTRY = /^(\s*-\s*["']?)([A-Za-z_][A-Za-z0-9_.-]*)(=)(.*?)(["']?\s*)$/s;
const COMPOSE_MAP_ENTRY = /^(\s*)([A-Za-z_][A-Za-z0-9_.-]*)(\s*:\s+)(.+)$/s;

/** Compose content: "- NAME=value" entries, "NAME: value" entries, and URL passwords. */
export function maskComposeContent(content: string): string {
  return mapLines(content, (line) => {
    const entry = COMPOSE_LIST_ENTRY.exec(line);
    if (entry) return `${entry[1]}${entry[2]}${entry[3]}${maskValue(entry[2]!, entry[4]!)}${entry[5]}`;
    const pair = COMPOSE_MAP_ENTRY.exec(line);
    if (pair) return `${pair[1]}${pair[2]}${pair[3]}${maskValue(pair[2]!, pair[4]!)}`;
    return maskUrlPasswords(line);
  });
}

// "Authorization=Bearer <value>": the scheme word is not the credential, the word after it is.
const hides = (name: string, value: string): boolean => isSecretName(name) && !isReference(value) && !isSwitch(value) && !/^(bearer|basic|token)$/i.test(value);

/**
 * Free text such as log lines and command lines: NAME=value pairs, "name":"value" in JSON,
 * --flag value, an Authorization value, and URL passwords. A quoted value may miss its
 * closing quote, because the line was cut.
 */
export function maskText(text: string): string {
  return maskUrlPasswords(
    text
      .replace(/(^|[\s"'])(--?[A-Za-z][A-Za-z0-9_-]*)([= ])("[^"\n]*(?:"|$)|'[^'\n]*(?:'|$)|[^\s"',;&]+)/gm, (whole, lead: string, flag: string, gap: string, value: string) =>
        hides(flag, value) && !value.startsWith('-') ? `${lead}${flag}${gap}${MASK}` : whole,
      )
      .replace(/\b([A-Za-z_][A-Za-z0-9_]*)=("[^"\n]*(?:"|$)|'[^'\n]*(?:'|$)|[^\s"',;&]+)/gm, (whole, name: string, value: string) => (hides(name, value) ? `${name}=${MASK}` : whole))
      .replace(/"([A-Za-z_][A-Za-z0-9_.-]*)"(\s*:\s*)"((?:[^"\\\n]|\\.)*)\\?(?:"|$)/gm, (whole, name: string, colon: string, value: string) =>
        value !== '' && hides(name, value) ? `"${name}"${colon}"${MASK}"` : whole,
      )
      .replace(/\b(Authorization\s*[:=]\s*["']?(?:Bearer|Basic|Token)?\s*)([^\s"',;]+)/gi, (_whole, lead: string) => `${lead}${MASK}`),
  );
}

/** A command line as a list of words: the word after a credential flag, and whatever maskText finds in each word. */
function maskCommand(words: string[]): string[] {
  return words.map((word, index) => {
    const previous = words[index - 1];
    if (previous !== undefined && /^--?[A-Za-z]/.test(previous) && !previous.includes('=') && !word.startsWith('-') && hides(previous, word)) return MASK;
    return maskText(word);
  });
}

function isScalarMap(value: unknown): value is Record<string, string | number | boolean | null> {
  return !!value && typeof value === 'object' && !Array.isArray(value) && Object.values(value).every((entry) => entry === null || typeof entry !== 'object');
}

/**
 * A copy of a response with credentials masked, at any depth: by name in the fields that
 * carry env or compose content and in messages, and inside URLs in every other string.
 */
export function maskResponse(value: unknown): unknown {
  if (typeof value === 'string') return maskUrlPasswords(value);
  if (Array.isArray(value)) return value.map(maskResponse);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [name, field] of Object.entries(value)) {
      if (typeof field === 'string' && ENV_FILE_FIELDS.has(name)) out[name] = maskEnvContent(field);
      else if (typeof field === 'string' && COMPOSE_FIELDS.has(name)) out[name] = maskComposeContent(field);
      else if (ENV_LIST_FIELDS.has(name) && Array.isArray(field) && field.every((entry) => typeof entry === 'string')) out[name] = field.map(maskAssignment);
      else if (COMMAND_FIELDS.has(name) && Array.isArray(field) && field.every((entry) => typeof entry === 'string')) out[name] = maskCommand(field);
      else if ((COMMAND_FIELDS.has(name) || MESSAGE_FIELD.test(name)) && typeof field === 'string') out[name] = maskText(field);
      else if ((ENV_LIST_FIELDS.has(name) || LABEL_FIELDS.has(name)) && isScalarMap(field)) {
        out[name] = Object.fromEntries(Object.entries(field).map(([key, entry]) => [key, typeof entry === 'string' ? maskValue(key, entry) : entry]));
      } else out[name] = maskResponse(field);
    }
    return out;
  }
  return value;
}

/**
 * True when text anywhere in the arguments carries a masked value, which must never be stored
 * as the real one. The mask counts wherever it stands, since it can follow a name, a flag, a
 * quote, a scheme or nothing at all. A longer row of asterisks is an ornament, not a mask.
 */
export function hasMaskedValue(value: unknown): boolean {
  if (typeof value === 'string') return /(?<!\*)\*{8}(?!\*)/.test(value);
  if (Array.isArray(value)) return value.some(hasMaskedValue);
  if (value && typeof value === 'object') return Object.values(value).some(hasMaskedValue);
  return false;
}
