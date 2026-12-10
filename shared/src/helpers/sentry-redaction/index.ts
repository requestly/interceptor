import { redactFilesystemPaths, redactHomeDirectoryShapes } from "./filesystem-path-redaction";
import { redactOAuthCredentials } from "./oauth-credential-redaction";
import { redactPii } from "./pii-rules";
import { scrubSensitiveFields } from "./sentry-scrubber";

export { redactFilesystemPaths, redactHomeDirectoryShapes } from "./filesystem-path-redaction";
export { redactOAuthCredentials } from "./oauth-credential-redaction";
export { applyPiiRules, hasKnownIssuerPrefix, isPiiKey, luhnValid, PII_REDACTED, redactPii } from "./pii-rules";
export { isSensitiveKey, scrubSensitiveFields, SENTRY_REDACTED } from "./sentry-scrubber";

export interface RedactSentryPayloadOptions {
  /** OS home directory. Omit where it is not known (browser); home-directory shapes are redacted instead. */
  homeDir?: string;
  /** User-chosen local folders, each collapsed to `<local-path>`. */
  localRoots?: readonly string[];
}

/**
 * One call for Sentry `beforeSend` / `beforeBreadcrumb`: PII rules, then credentials,
 * then filesystem paths. Never mutates `input`; returns a redacted copy.
 */
export function redactSentryPayload<T>(input: T, options: RedactSentryPayloadOptions = {}): T {
  const { homeDir, localRoots = [] } = options;
  let result = redactPii(input);
  result = scrubSensitiveFields(redactOAuthCredentials(result));
  if (homeDir || localRoots.length > 0) result = redactFilesystemPaths(result, homeDir ?? "", localRoots);
  if (!homeDir) result = redactHomeDirectoryShapes(result);
  return result;
}
