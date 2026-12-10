// Ported from requestly-api-client packages/utils/src/sentry-scrubber.ts (ADR-099, RQ-2662).
// Changes from the source: returns a copy instead of mutating in place, and the
// Arc-only `rqmock_` token rule is dropped. Key-based only, anchored (`^...$`) so
// benign keys like `tokenCount` or `secretName` are left intact.

import { redactTree } from "./walk";

export const SENTRY_REDACTED = "[REDACTED]";

// Case-insensitive; `[-_]?` covers snake_case, camelCase and HTTP-header spellings.
const SENSITIVE_KEY_PATTERNS: readonly RegExp[] = [
  /^upload[-_]?session[-_]?url$/i,
  /^authorization$/i,
  /^proxy[-_]?authorization$/i,
  /^bearer$/i,
  /^cookie$/i,
  /^set[-_]?cookie$/i,
  /^token$/i,
  /^(access|refresh|id|session|auth|csrf|xsrf)[-_]?token$/i,
  /^x[-_]?csrf[-_]?token$/i,
  /^x[-_]?auth[-_]?token$/i,
  /^api[-_]?key$/i,
  /^x[-_]?api[-_]?key$/i,
  /^secret$/i,
  /^client[-_]?secret$/i,
  /^private[-_]?key$/i,
  /^password$/i,
  /^passwd$/i,
  /^sasl[-_]?password$/i,
];

export function isSensitiveKey(key: string): boolean {
  return SENSITIVE_KEY_PATTERNS.some((re) => re.test(key));
}

/** Replaces values at sensitive keys (any depth) with `[REDACTED]`. Returns a copy. */
export function scrubSensitiveFields<T>(value: T): T {
  return redactTree(value, { key: isSensitiveKey, marker: SENTRY_REDACTED });
}
