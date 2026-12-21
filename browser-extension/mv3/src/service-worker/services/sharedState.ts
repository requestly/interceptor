/**
 * Rules for the `$sharedState` object that Request and Response code rules read and write
 * (RQ-3058, RQ-3067, RQ-6994).
 *
 * The page script sends the page's `window.__REQUESTLY__.sharedState` to the service worker before
 * the page unloads, and the service worker puts it back on the next page in the same tab. That
 * message comes through the client content-script relay, which any script on the page can use, so
 * its value is untrusted:
 *
 * - it is kept only when it is a plain JSON object, as a JSON copy without `__proto__`,
 *   `constructor` or `prototype` keys;
 * - it is kept under the origin of the page that sent it, and given back only to a page of that
 *   origin. One site can no longer put state into another site's code rules in the same tab.
 *
 * Pure functions only, so the unit tests run without the extension APIs.
 */

/** Saved shared state of one tab: one state per page origin. */
export type SharedStateByOrigin = Record<string, Record<string, unknown>>;

const BLOCKED_KEYS = new Set(["__proto__", "constructor", "prototype"]);

const isPlainObject = (value: unknown): value is Record<string, unknown> => {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
};

/**
 * A JSON copy of `value` without prototype keys at any depth, or undefined when `value` is not a
 * plain object or cannot be written as JSON.
 */
export const sanitizeSharedState = (value: unknown): Record<string, unknown> | undefined => {
  if (!isPlainObject(value)) return undefined;
  let json: string | undefined;
  try {
    json = JSON.stringify(value);
  } catch {
    return undefined;
  }
  if (json === undefined) return undefined;
  const copy: unknown = JSON.parse(json, (key, v) => (BLOCKED_KEYS.has(key) ? undefined : v));
  return isPlainObject(copy) ? copy : undefined;
};

/** The origin of a URL, or undefined for a URL with no real (non-opaque) origin. */
export const originOf = (url: string | undefined): string | undefined => {
  if (!url) return undefined;
  try {
    const origin = new URL(url).origin;
    return origin === "null" ? undefined : origin;
  } catch {
    return undefined;
  }
};

/**
 * The tab's saved states after the page at `origin` sends `value`. A message with no real origin
 * changes nothing; a value that is not a plain object clears that origin's state.
 */
export const withSharedState = (
  saved: SharedStateByOrigin | undefined,
  origin: string | undefined,
  value: unknown
): SharedStateByOrigin => {
  const next: SharedStateByOrigin = { ...(isPlainObject(saved) ? saved : {}) };
  if (!origin || origin === "null") return next;
  const state = sanitizeSharedState(value);
  if (state) next[origin] = state;
  else delete next[origin];
  return next;
};

/** The state to put on a page at `url`: only what a page of the same origin saved, else `{}`. */
export const sharedStateFor = (saved: SharedStateByOrigin | undefined, url: string | undefined) => {
  const origin = originOf(url);
  if (!origin || !isPlainObject(saved) || !Object.prototype.hasOwnProperty.call(saved, origin)) return {};
  return saved[origin];
};
