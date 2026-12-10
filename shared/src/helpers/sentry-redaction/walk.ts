// Ported from the `redactInternal` walkers in requestly-api-client
// packages/utils/src/filesystem-path-redaction.ts and oauth-credential-redaction.ts.
// Copy-on-change: never mutates the input; an unchanged subtree is returned by
// reference. A shared subtree or cycle resolves to its redacted copy via the memo.

export interface WalkRules {
  /** Rewrites every string reached that is not under a sensitive key. */
  string?: (value: string) => string;
  /** True when the value at `key` must be replaced. `path` = keys from the root (array indexes skipped). */
  key?: (key: string, path: readonly string[]) => boolean;
  /** Replacement for primitives under a sensitive key. */
  marker: string;
}

function redactSensitiveValue(
  value: unknown,
  rules: WalkRules,
  memo: WeakMap<object, unknown>,
  path: string[]
): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value !== "object") return rules.marker;
  // `set-cookie` arrives as string[]; a repeated header is an array too. Redact each
  // string element; recursing would lose the key context and leak them in cleartext.
  if (Array.isArray(value)) {
    return value.map((item) => (typeof item === "string" ? rules.marker : walk(item, rules, memo, path)));
  }
  return walk(value, rules, memo, path);
}

function walk(input: unknown, rules: WalkRules, memo: WeakMap<object, unknown>, path: string[]): unknown {
  if (input === null || input === undefined) return input;

  if (typeof input === "string") {
    if (!rules.string) return input;
    const scrubbed = rules.string(input);
    return scrubbed === input ? input : scrubbed;
  }

  if (typeof input !== "object") return input;

  // Walking built-ins breaks their semantics.
  if (input instanceof Date || input instanceof RegExp) return input;

  const memoized = memo.get(input);
  if (memoized !== undefined) return memoized;

  if (Array.isArray(input)) {
    let changed = false;
    const next: unknown[] = new Array(input.length);
    // Registered before recursing so a cycle resolves to the redacted container.
    // A cyclic reference then differs from its original, which forces `changed`.
    memo.set(input, next);
    for (let i = 0; i < input.length; i++) {
      const item = input[i];
      const replaced = walk(item, rules, memo, path);
      next[i] = replaced;
      if (replaced !== item) changed = true;
    }
    if (!changed) {
      memo.set(input, input);
      return input;
    }
    return next;
  }

  const keys = Reflect.ownKeys(input).filter((k): k is string => typeof k === "string");
  let changed = false;
  const next: Record<string, unknown> = {};
  memo.set(input, next);
  for (const key of keys) {
    const value: unknown = Reflect.get(input, key);
    const childPath = [...path, key];
    const replaced = rules.key?.(key, path)
      ? redactSensitiveValue(value, rules, memo, childPath)
      : walk(value, rules, memo, childPath);
    next[key] = replaced;
    if (replaced !== value) changed = true;
  }
  if (!changed) {
    memo.set(input, input);
    return input;
  }
  return next;
}

export function redactTree<T>(input: T, rules: WalkRules): T {
  return walk(input, rules, new WeakMap(), []) as T;
}
