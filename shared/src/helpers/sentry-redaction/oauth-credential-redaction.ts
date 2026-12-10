// Ported from requestly-api-client packages/utils/src/oauth-credential-redaction.ts
// (OAuth tokens + AWS SigV4 credentials).

import { redactTree } from "./walk";

const REDACTED = "[redacted]";

// Not `code`: it collides with error/status codes. CODE_QUERY_PATTERN covers `code=`.
const REDACTED_KEYS = new Set<string>([
  "accessToken",
  "refreshToken",
  "idToken",
  "access_token",
  "refresh_token",
  "id_token",
  "client_secret",
  "clientSecret",
  "accessKeyId",
  "secretAccessKey",
  "sessionToken",
  "access_key_id",
  "secret_access_key",
  "session_token",
]);

// Wider than RFC 6749 token68: real providers emit tokens with `|`, `:`, etc.
const BEARER_TOKEN_PATTERN = /\bBearer\s+\S+/g;
const CODE_QUERY_PATTERN = /(\bcode=)[^&\s]+/g;
// Anchored on a param delimiter so `?tokenizer=x` and `?not_a_token=1` are left alone.
// `#` counts: the OAuth implicit flow returns `access_token` in the fragment.
const SECRET_QUERY_PARAM_PATTERN = /(^|[?&;#\s])(access_token|refresh_token|id_token|api_key|apikey|password|token|secret|session)=[^&\s;#]+/gi;
const AWS_ACCESS_KEY_PATTERN = /\bAKIA[0-9A-Z]{16}\b/g;
const AWS_AMZ_SECURITY_TOKEN_PATTERN = /(X-Amz-Security-Token=)[^&\s]+/gi;
const AWS_AMZ_SIGNATURE_PATTERN = /(X-Amz-Signature=)[^&\s]+/gi;

function scrubString(input: string): string {
  return input
    .replace(BEARER_TOKEN_PATTERN, `Bearer ${REDACTED}`)
    .replace(CODE_QUERY_PATTERN, `$1${REDACTED}`)
    .replace(SECRET_QUERY_PARAM_PATTERN, `$1$2=${REDACTED}`)
    .replace(AWS_ACCESS_KEY_PATTERN, REDACTED)
    .replace(AWS_AMZ_SECURITY_TOKEN_PATTERN, `$1${REDACTED}`)
    .replace(AWS_AMZ_SIGNATURE_PATTERN, `$1${REDACTED}`);
}

/** Redacts OAuth/AWS credential keys and credential shapes in strings. Returns a copy. */
export function redactOAuthCredentials<T>(input: T): T {
  return redactTree(input, { string: scrubString, key: (key) => REDACTED_KEYS.has(key), marker: REDACTED });
}
