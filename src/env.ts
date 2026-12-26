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

const SECRET_NAME = /KEY|TOKEN|SECRET|PASS|COOKIE|CREDENTIAL|AUTH|DSN|WEBHOOK/i;

/** True when the name of a variable says its value is a credential. */
export function isSecretName(name: string): boolean {
  if (SECRET_NAME.test(name)) return true;
  // DB_PWD is a password; PWD and OLDPWD are working directories.
  return /PWD/i.test(name) && !/^(OLD)?PWD$/i.test(name);
}

/** A value that only points at a variable (${DB_PASS}, $DB_PASS) holds nothing to hide. */
function isReference(value: string): boolean {
  return /^["']?\$(\{[^}]*\}|[A-Za-z_][A-Za-z0-9_]*)["']?$/.test(value.trim());
}

/** scheme://user:password@host -> scheme://user:********@host */
export function maskUrlPasswords(text: string): string {
  return text.replace(/(:\/\/[^\s:/@]*:)([^\s@/]+)(@)/g, (whole, lead: string, password: string, at: string) => (isReference(password) ? whole : `${lead}${MASK}${at}`));
}

function maskValue(name: string, value: string): string {
  if (value.trim() === '' || isReference(value)) return value;
  return isSecretName(name) ? MASK : maskUrlPasswords(value);
}

const ASSIGNMENT = /^(\s*(?:export\s+)?)([A-Za-z_][A-Za-z0-9_.-]*)(\s*=\s*)(.*)$/;

/** One NAME=value entry. */
function maskAssignment(entry: string): string {
  const match = ASSIGNMENT.exec(entry);
  if (!match) return maskUrlPasswords(entry);
  const [, lead, name, equals, value] = match;
  return `${lead}${name}${equals}${maskValue(name!, value!)}`;
}

export function maskEnvContent(content: string): string {
  return content.split('\n').map(maskAssignment).join('\n');
}

const COMPOSE_LIST_ENTRY = /^(\s*-\s*["']?)([A-Za-z_][A-Za-z0-9_.-]*)(=)(.*?)(["']?\s*)$/;
const COMPOSE_MAP_ENTRY = /^(\s*)([A-Z_][A-Z0-9_]*)(\s*:\s+)(.+)$/;

/** Compose content: "- NAME=value" entries, "NAME: value" entries with a name in capitals, and URL passwords. */
export function maskComposeContent(content: string): string {
  return content
    .split('\n')
    .map((line) => {
      const entry = COMPOSE_LIST_ENTRY.exec(line);
      if (entry) return `${entry[1]}${entry[2]}${entry[3]}${maskValue(entry[2]!, entry[4]!)}${entry[5]}`;
      const pair = COMPOSE_MAP_ENTRY.exec(line);
      if (pair) return `${pair[1]}${pair[2]}${pair[3]}${maskValue(pair[2]!, pair[4]!)}`;
      return maskUrlPasswords(line);
    })
    .join('\n');
}

/** Free text such as log lines: NAME=value pairs with a credential name, and URL passwords. */
export function maskText(text: string): string {
  const pairs = text.replace(/\b([A-Za-z_][A-Za-z0-9_]*)=("[^"\n]*"|'[^'\n]*'|[^\s"',;&]+)/g, (whole, name: string, value: string) =>
    isSecretName(name) && !isReference(value) ? `${name}=${MASK}` : whole,
  );
  return maskUrlPasswords(pairs);
}

function isScalarMap(value: unknown): value is Record<string, string | number | boolean | null> {
  return !!value && typeof value === 'object' && !Array.isArray(value) && Object.values(value).every((entry) => entry === null || typeof entry !== 'object');
}

/** A copy of a response with credentials masked in the fields that carry env or compose content, at any depth. */
export function maskResponse(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(maskResponse);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [name, field] of Object.entries(value)) {
      if (typeof field === 'string' && ENV_FILE_FIELDS.has(name)) out[name] = maskEnvContent(field);
      else if (typeof field === 'string' && COMPOSE_FIELDS.has(name)) out[name] = maskComposeContent(field);
      else if (ENV_LIST_FIELDS.has(name) && Array.isArray(field) && field.every((entry) => typeof entry === 'string')) out[name] = field.map(maskAssignment);
      else if (ENV_LIST_FIELDS.has(name) && isScalarMap(field)) {
        out[name] = Object.fromEntries(Object.entries(field).map(([key, entry]) => [key, typeof entry === 'string' ? maskValue(key, entry) : entry]));
      } else out[name] = maskResponse(field);
    }
    return out;
  }
  return value;
}

/** True when text anywhere in the arguments carries a masked value, which must never be stored as the real one. */
export function hasMaskedValue(value: unknown): boolean {
  if (typeof value === 'string') return /[=:]\s*["']?\*{8}/.test(value);
  if (Array.isArray(value)) return value.some(hasMaskedValue);
  if (value && typeof value === 'object') return Object.values(value).some(hasMaskedValue);
  return false;
}
