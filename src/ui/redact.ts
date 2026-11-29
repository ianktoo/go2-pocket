/**
 * Secret redaction for anything that leaves the app as text (the in-app log,
 * exported log files). Pure module — no DOM, no storage — so it can be unit
 * tested in Node (scripts/check-log-redaction.mjs).
 *
 * Two layers:
 *  1. Exact secrets: values the app knows are secret (saved hotspot passwords,
 *     AES keys) are registered with `addSecret` and masked wherever they appear.
 *  2. Patterns: `password: x`, `token=x`, 32-hex AES keys, Bearer tokens and
 *     long base64/hex blobs (RSA/extData payloads, SDP bodies) are masked even
 *     when the app never registered them.
 *
 * Over-redaction is acceptable; leaking a credential into a shared log is not.
 */

const MIN_SECRET_LENGTH = 6;
const secrets = new Set<string>();

/** Register an exact secret value. Short values are ignored (too many false hits). */
export function addSecret(value: string | null | undefined): void {
  if (typeof value === 'string' && value.length >= MIN_SECRET_LENGTH) secrets.add(value);
}

export function clearSecrets(): void { secrets.clear(); }

// name[:=]value where the name looks credential-like. The lookbehind stops a
// match from starting in the middle of a word ("monkey: 1" is not "key: 1").
const KEY_VALUE = /(?<![\w-])((?:["']?)(?:[\w-]*(?:password|passwd|pwd|secret|token|aes_?key|api_?key)[\w-]*|key|psk|authorization)(?:["']?)\s*[:=]\s*)("[^"]*"|'[^']*'|(?:Bearer|Basic)\s+[^\s,;&}\]]+|[^\s,;&}\]]+)/gi;
const BEARER = /\bBearer\s+[A-Za-z0-9._~+/=-]+/gi;
const HEX32 = /\b[0-9a-f]{32}\b/gi;
const BLOB = /[A-Za-z0-9+/=_-]{120,}/g;

function escapeRegExp(s: string): string { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

export function redact(text: string): string {
  let out = text;
  // Longest first so a secret that contains another secret is masked whole.
  for (const secret of [...secrets].sort((a, b) => b.length - a.length)) {
    out = out.replace(new RegExp(escapeRegExp(secret), 'g'), '[redacted]');
  }
  out = out.replace(KEY_VALUE, (_m, name: string) => `${name}"[redacted]"`);
  out = out.replace(BEARER, 'Bearer [redacted]');
  out = out.replace(HEX32, '[redacted-key]');
  out = out.replace(BLOB, m => `[redacted-blob:${m.length}]`);
  return out;
}
