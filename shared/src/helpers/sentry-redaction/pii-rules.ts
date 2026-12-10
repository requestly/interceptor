// PII value rules ported from requestly-api-client
// packages/egress-guard/src/rules/admitted.ts (RQ-6191, ADR-251 B3), and the
// identity key names from packages/egress-guard/src/analytics/identity.ts.
// The `Basic <base64>` rule is new here (Arc has none).

import { redactTree } from "./walk";

export const PII_REDACTED = "[PII]";

/** Luhn checksum: the card rule's per-match validator. */
export function luhnValid(digits: string): boolean {
  let sum = 0;
  let alternate = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let digit = digits.charCodeAt(i) - 48;
    if (digit < 0 || digit > 9) return false;
    if (alternate) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
    alternate = !alternate;
  }
  return sum % 10 === 0;
}

// Luhn alone admits ~10% of random digit runs (a 13-digit epoch-millis timestamp
// is "a card" one time in ten). Real PANs start with a known issuer range.
export function hasKnownIssuerPrefix(digits: string): boolean {
  if (digits.startsWith("4")) return true; // Visa
  const two = Number(digits.slice(0, 2));
  if (two >= 51 && two <= 55) return true; // Mastercard
  const four = Number(digits.slice(0, 4));
  if (four >= 2221 && four <= 2720) return true; // Mastercard 2-series
  if (two === 34 || two === 37) return true; // Amex
  if (digits.startsWith("6011") || two === 65) return true; // Discover
  if (two === 35) return true; // JCB
  return false;
}

// `Basic` + base64 that decodes to `user:pass`. The decode check keeps prose
// such as "Basic usage" or "Basic authentication" intact.
function isBasicCredential(token: string): boolean {
  if (token.length < 4 || token.length % 4 !== 0 || typeof atob !== "function") return false;
  try {
    return atob(token).includes(":");
  } catch {
    return false;
  }
}

interface ValueRule {
  pattern: RegExp;
  replacement: string;
  validate?: (match: string) => boolean;
}

const PII_VALUE_RULES: readonly ValueRule[] = [
  {
    pattern: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}\b/g,
    replacement: "<email>",
  },
  {
    pattern: /\b\d{13,19}\b/g,
    validate: (match) => luhnValid(match) && hasKnownIssuerPrefix(match),
    replacement: "<card>",
  },
  {
    // Formatted international numbers only (+CC then grouped digits); bare digit runs are not phones.
    pattern: /(^|[\s:=(["'])\+\d{1,3}[ -]\d{2,5}([ -]\d{2,5}){1,3}\b/g,
    validate: (match) => {
      const digits = match.replace(/\D/g, "");
      return digits.length >= 8 && digits.length <= 15;
    },
    replacement: "$1<phone>",
  },
  {
    pattern: /(\bBasic\s+)([A-Za-z0-9+/]+={0,2})(?![A-Za-z0-9+/=])/g,
    validate: (match) => isBasicCredential(match.replace(/^Basic\s+/, "")),
    replacement: "$1[redacted]",
  },
];

/** Applies every PII value rule to one string. Linear in the string length. */
export function applyPiiRules(value: string): string {
  let out = value;
  for (const rule of PII_VALUE_RULES) {
    const { validate, replacement } = rule;
    out = out.replace(rule.pattern, (match: string, ...rest: unknown[]) => {
      if (validate && !validate(match)) return match;
      const firstGroup = typeof rest[0] === "string" ? rest[0] : "";
      return replacement.replace("$1", firstGroup);
    });
  }
  return out;
}

// Matched on the normalised name: `display_name`, `displayName`, `Display Name` are one key.
const PII_KEYS = new Set(["name", "displayname", "fullname", "email"]);

// Sentry's own `name` fields (SDK, packages, os/browser/runtime contexts) are not PII;
// redacting them breaks Sentry's OS/browser filters. App-set contexts are still redacted.
const SENTRY_CONTEXTS_WITH_NAME = new Set([
  "os",
  "browser",
  "runtime",
  "device",
  "app",
  "culture",
  "cloud_resource",
  "gpu",
]);

function isSentryStructuralName(path: readonly string[]): boolean {
  if (path[0] === "sdk") return path.length === 1 || (path.length === 2 && path[1] === "packages");
  return path.length === 2 && path[0] === "contexts" && SENTRY_CONTEXTS_WITH_NAME.has(path[1]);
}

export function isPiiKey(key: string, path: readonly string[] = []): boolean {
  const normalized = key.toLowerCase().replace(/[^a-z0-9]/g, "");
  if (!PII_KEYS.has(normalized)) return false;
  return !(normalized === "name" && isSentryStructuralName(path));
}

/** Redacts PII keys and email/card/phone/Basic-credential values. Returns a copy. */
export function redactPii<T>(input: T): T {
  return redactTree(input, { string: applyPiiRules, key: isPiiKey, marker: PII_REDACTED });
}
