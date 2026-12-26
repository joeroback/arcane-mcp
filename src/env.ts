// Masking of env file content in what the tools return.
//
// Arcane returns the .env content of git syncs and projects as it is stored. A value is
// masked when the name of its variable says it is a credential; everything else stays
// readable. Nothing here judges the values themselves.

export const MASK = '********';

/** Response fields that hold env file content. */
const ENV_FIELDS = new Set(['envContent', 'preDeployEnv']);

const SECRET_NAME = /KEY|TOKEN|SECRET|PASS|COOKIE|CREDENTIAL/i;
const ASSIGNMENT = /^(\s*(?:export\s+)?)([A-Za-z_][A-Za-z0-9_.-]*)(\s*=\s*)(.*)$/;

export function maskEnvContent(content: string): string {
  return content
    .split('\n')
    .map((line) => {
      const match = ASSIGNMENT.exec(line);
      if (!match) return line;
      const [, lead, name, equals, value] = match;
      return SECRET_NAME.test(name!) && value!.trim() !== '' ? `${lead}${name}${equals}${MASK}` : line;
    })
    .join('\n');
}

/** A copy of a response with the env content fields masked, at any depth. */
export function maskEnvFields(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(maskEnvFields);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [name, field] of Object.entries(value)) {
      out[name] = ENV_FIELDS.has(name) && typeof field === 'string' ? maskEnvContent(field) : maskEnvFields(field);
    }
    return out;
  }
  return value;
}

/** True when text anywhere in the arguments carries a masked value, which must never be stored as the real one. */
export function hasMaskedValue(value: unknown): boolean {
  if (typeof value === 'string') return /=\s*\*{8}\s*$/m.test(value);
  if (Array.isArray(value)) return value.some(hasMaskedValue);
  if (value && typeof value === 'object') return Object.values(value).some(hasMaskedValue);
  return false;
}
