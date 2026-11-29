/**
 * Redaction for anything the app writes to the device log or shows as
 * diagnostics (logs never carry enrollment URLs, pairing
 * codes, keys or tokens). It is a backstop: code must not log prompt,
 * message or terminal bodies in the first place, and no pattern can
 * recognise those.
 *
 * Each rule replaces a match with a fixed marker naming what was removed, so
 * a redacted line still says what kind of value was there.
 */
interface Rule {
  readonly label: string;
  readonly pattern: RegExp;
}

const RULES: readonly Rule[] = [
  // PEM blocks (private keys, certificates) before the base64 rule eats their bodies.
  { label: "pem", pattern: /-----BEGIN [A-Z0-9 ]+-----[\s\S]*?-----END [A-Z0-9 ]+-----/g },
  // Tailscale sign-in and control URLs (the auth_url of Mesh Core's status):
  // whoever opens one can enrol a device into the user's tailnet.
  {
    label: "sign-in url",
    pattern: /https?:\/\/(?:login|controlplane)\.tailscale\.com\/[^\s"'<>)]*/gi,
  },
  // Tailscale key and token spellings: nodekey:, privkey:, mkey:, discokey:, nlpriv:, tskey-…
  {
    label: "tailscale key",
    pattern: /\b(?:nodekey|privkey|mkey|discokey|nlpriv|nlpub|tlpub):[0-9a-f]{16,}\b/gi,
  },
  { label: "tailscale key", pattern: /\btskey-[A-Za-z0-9-]{8,}/g },
  // Mesh Core's comparison code (xxxx-xxxx-xxxx-xxxx, from the TLS exporter).
  { label: "pairing code", pattern: /\b[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}\b/gi },
  // Authorization headers and bearer tokens.
  { label: "token", pattern: /\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/g },
  // JSON fields that name a secret, whatever the value looks like.
  {
    label: "secret field",
    pattern:
      /"(?:auth_url|token|access_token|refresh_token|secret|password|private_key|key)"\s*:\s*"(?:[^"\\]|\\.)*"/gi,
  },
  // Long hex (raw keys, digests of key material) and long base64 runs.
  { label: "hex", pattern: /\b[0-9a-f]{32,}\b/gi },
  { label: "base64", pattern: /(?<![A-Za-z0-9+/])[A-Za-z0-9+/]{40,}={0,2}(?![A-Za-z0-9+/=])/g },
];

/** `text` with every secret-shaped value replaced by `[redacted <kind>]`. */
export function redactSecrets(text: string): string {
  let redacted = text;
  for (const rule of RULES) {
    redacted = redacted.replace(rule.pattern, (match) => {
      if (rule.label !== "secret field") return `[redacted ${rule.label}]`;
      const colon = match.indexOf(":");
      return `${match.slice(0, colon)}: "[redacted]"`;
    });
  }
  return redacted;
}

/**
 * One log argument as text, redacted. Errors keep their name, code and
 * message, not their stack; objects are serialised and redacted as a whole.
 */
export function redactLogValue(value: unknown): string {
  if (value instanceof Error) {
    const code = "code" in value ? value.code : undefined;
    const prefix = typeof code === "string" ? `${value.name} [${code}]` : value.name;
    return redactSecrets(`${prefix}: ${value.message}`);
  }
  if (typeof value === "string") return redactSecrets(value);
  if (value === undefined || typeof value === "function" || typeof value === "symbol") {
    return String(value);
  }
  try {
    return redactSecrets(JSON.stringify(value) ?? String(value));
  } catch {
    return "[unserialisable value]";
  }
}
