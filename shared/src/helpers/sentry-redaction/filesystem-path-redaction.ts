// Ported from requestly-api-client packages/utils/src/filesystem-path-redaction.ts
// (RQ-4641, RQ-6612, RQ-6190). Strips the OS home directory (and the username it
// embeds) and user-chosen local roots from every string. No `node:os` import, so
// browser consumers stay safe: callers pass `homeDir` and `localRoots` in.

import { redactTree } from "./walk";

const REDACTED_HOME = "<home>";
const REDACTED_LOCAL_PATH = "<local-path>";

function escapeRegExp(input: string): string {
  return input.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// Case-insensitive (Windows/macOS filesystems are). Longest root first, because
// regex alternation stops at the first match, so a nested root must win.
function buildRootsPattern(roots: readonly string[]): RegExp | null {
  // A bare POSIX root would match every `/` and corrupt unrelated strings.
  const nonEmpty = roots.filter((root) => root.length > 0 && root.replace(/\\/g, "/") !== "/");
  if (nonEmpty.length === 0) return null;
  const variants = new Set<string>();
  for (const root of nonEmpty) {
    variants.add(root);
    variants.add(root.replace(/\\/g, "/"));
    variants.add(root.replace(/\//g, "\\"));
  }
  const alternation = [...variants]
    .sort((a, b) => b.length - a.length)
    .map(escapeRegExp)
    .join("|");
  return new RegExp(alternation, "gi");
}

function replaceAll<T>(input: T, pattern: RegExp, replacement: string): T {
  return redactTree(input, { string: (s) => s.replace(pattern, replacement), marker: replacement });
}

/**
 * Replaces each `localRoots` entry with `<local-path>`, then `homeDir` with `<home>`,
 * in every string reachable in `input`. Roots run first so a project folder under
 * the home directory disappears as one unit. No-op when both are empty.
 */
export function redactFilesystemPaths<T>(input: T, homeDir: string, localRoots: readonly string[] = []): T {
  let result = input;
  const rootsPattern = buildRootsPattern(localRoots);
  if (rootsPattern !== null) result = replaceAll(result, rootsPattern, REDACTED_LOCAL_PATH);
  const homePattern = buildRootsPattern(homeDir.length > 0 ? [homeDir] : []);
  if (homePattern !== null) result = replaceAll(result, homePattern, REDACTED_HOME);
  return result;
}

// `/Users/<name>`, `/home/<name>`, `C:\Users\<name>` for a process with no homeDir.
// Group 1 anchors on start or a char that cannot continue a URL (`[^\w.-]`), so
// `https://host/Users/42` is left alone. No lookbehind (older WebKit cannot parse it).
// A Windows profile name may hold spaces and apostrophes; a closing quote is kept.
const HOME_DIR_SHAPES = /(^|[^\w.-])(\/(?:Users|home)\/[^/\\\s'"`<>]+|[A-Za-z]:[\\/]Users[\\/](?:[^\\/\n'"`<>]|'(?=[^\\/\n'"`<>\s]))+)/gi;

/** Replaces every home-directory-shaped prefix in `input` with `<home>`, keeping the rest of the path. */
export function redactHomeDirectoryShapes<T>(input: T): T {
  return replaceAll(input, HOME_DIR_SHAPES, `$1${REDACTED_HOME}`);
}
