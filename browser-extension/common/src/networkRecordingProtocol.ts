/**
 * Network recording groups: wire types shared by the service worker, the side panel and the LTS
 * contract. Everything here is opt-in per start (`config.groups === true`) and additive: a recording
 * that did not opt in never produces any of these messages.
 */

export const GROUP_NAME_MAX_LENGTH = 60;
export const DEFAULT_GROUP_NAME = "Default group";
export const NEW_GROUP_BASE_NAME = "Group";
export const ANALYTICS_BACKLOG_LIMIT = 500;
export const MANIFEST_VERSION = 1;

export type GroupNameRejection = "empty" | "duplicate" | "reserved-chars" | "edge-colon" | "too-long" | "line-break";

const LINE_BREAK = /[\n\r\u2028\u2029]/;

/**
 * The names LTS can't use are the names the recorder refuses (REC8). Whitespace is trimmed, and a
 * duplicate is an exact match after trimming ("Login" and "login" are different names).
 */
export const validateGroupName = (
  raw: string,
  otherNames: string[]
): { ok: true; name: string } | { ok: false; reason: GroupNameRejection } => {
  const text = typeof raw === "string" ? raw : "";
  const name = text.trim();
  if (!name) return { ok: false, reason: "empty" };
  if (LINE_BREAK.test(text)) return { ok: false, reason: "line-break" };
  if (name.includes("::")) return { ok: false, reason: "reserved-chars" };
  if (name.startsWith(":") || name.endsWith(":")) return { ok: false, reason: "edge-colon" };
  if (Array.from(name).length > GROUP_NAME_MAX_LENGTH) return { ok: false, reason: "too-long" };
  if (otherNames.includes(name)) return { ok: false, reason: "duplicate" };
  return { ok: true, name };
};

export type RecorderAnalyticsEventName =
  | "group_created"
  | "group_renamed"
  | "requests_moved"
  | "requests_deleted"
  | "undo_used"
  | "recording_paused"
  | "recording_resumed"
  | "recording_auto_stopped_time_limit";

/** Counts and booleans only. Group names never travel in analytics. */
export interface RecorderAnalyticsProps {
  count?: number;
  bulk?: boolean;
}

export interface RecorderAnalyticsEvent {
  id: string;
  event: RecorderAnalyticsEventName;
  props: RecorderAnalyticsProps;
  at: number;
}

export interface GroupsManifestGroup {
  id: string;
  name: string;
  isDefault: boolean;
  requestIds: string[];
}

/** `moves` and `deletes` count operations (one per Move or Delete), not requests. */
export interface RecordingStats {
  groupsCreated: number;
  renames: number;
  moves: number;
  deletes: number;
  undos: number;
  pauses: number;
  pausedMs: number;
}

/** Full snapshot. Applying it twice is harmless and the higher revision wins. */
export interface GroupsManifest {
  version: typeof MANIFEST_VERSION;
  revision: number;
  groups: GroupsManifestGroup[];
  deletedRequestIds: string[];
  stats: RecordingStats;
}

export interface PortStateMessage {
  type: "state";
  targetTabId: number;
  revision: number;
  paused: boolean;
  pausedMs: number;
  activeGroupId: string;
  deletedCount: number;
}

export interface PortAnalyticsMessage extends RecorderAnalyticsEvent {
  type: "analytics";
}

export interface PortManifestMessage {
  type: "manifest";
  manifest: GroupsManifest;
}

/** Messages the extension posts on the `network-recording` port. */
export type NetworkRecordingPortMessage =
  | { type: "subscribed"; targetTabId: number }
  | { type: "entry"; entry: unknown }
  | { type: "complete" }
  | { type: "error"; error: string }
  | PortStateMessage
  | PortAnalyticsMessage
  | PortManifestMessage;

// --- Side panel (internal, not part of the LTS contract) -----------------------------------------

export interface PanelGroup {
  id: string;
  name: string;
  isDefault: boolean;
  requestIds: string[];
}

/** Everything the panel needs to redraw the grouped list, except the entries themselves. */
export interface PanelGroupsView {
  revision: number;
  groups: PanelGroup[];
  activeGroupId: string;
  paused: boolean;
  /** Time spent in pauses that already ended. */
  pausedMsClosed: number;
  /** Start of the pause in progress, or null. */
  pausedAt: number | null;
  deletedCount: number;
}

export type GroupCommandFailure = "not-recording" | "not-grouped" | "unknown-group" | "nothing-to-do" | "stale";

export type NewGroupResult = { ok: true; groupId: string } | { ok: false; reason: GroupCommandFailure };
export type RenameGroupResult = { ok: true } | { ok: false; reason: GroupNameRejection | GroupCommandFailure };
export type OperationResult = { ok: true; opId: string; count: number } | { ok: false; reason: GroupCommandFailure };
export type SimpleResult = { ok: true } | { ok: false; reason: GroupCommandFailure };

// --- Response details (opt-in per start with `config.responseDetails`) ---------------------------

export const CAPABILITY_RESPONSE_DETAILS = "responseDetails";
export const RESPONSE_DETAILS_VERSION = 1;

/** UTF-8 byte length of `text`, as TextEncoder would encode it, without allocating the bytes. */
export const utf8ByteLength = (text: string): number => {
  let bytes = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code < 0xdc00 && (text.charCodeAt(i + 1) & 0xfc00) === 0xdc00) {
      bytes += 4;
      i += 1;
    } else bytes += 3;
  }
  return bytes;
};

export interface HarHeader {
  name: string;
  value: string;
}

export interface HarCookie {
  name: string;
  value: string;
  path?: string;
  domain?: string;
  /** ISO 8601, from Expires or Max-Age. */
  expires?: string;
  httpOnly?: boolean;
  secure?: boolean;
  sameSite?: "Strict" | "Lax" | "None";
}

export type BodyState = "captured" | "empty" | "too-large" | "binary" | "media" | "not-captured";

export interface BodyInfo {
  state: BodyState;
  /** "" when unknown. */
  mimeType: string;
  /** UTF-8 byte length of the body as recorded; for "too-large", the size that went over the cap; -1 unknown. */
  size: number;
  /** Request bodies of non-POST page captures only. Response text stays in entry.response.content.text. */
  text?: string;
}

export interface RedirectHop {
  request: {
    method: string;
    url: string;
    headers: HarHeader[];
    cookies: HarCookie[];
    body: BodyInfo;
  };
  response: {
    status: number;
    statusText: string;
    location: string;
    headers: HarHeader[];
    cookies: HarCookie[];
  };
  startedDateTime: string;
  serverIPAddress?: string;
}

export interface RecordedDetailsV1 {
  v: typeof RESPONSE_DETAILS_VERSION;
  source: "webRequest" | "page";
  api?: "xhr" | "fetch";
  paired?: boolean;
  /**
   * The final request: the one entry.response belongs to. An unpaired page capture has no observed
   * redirects, so this is the request the page sent and the target stays in entry.response.redirectURL.
   */
  request: {
    method: string;
    url: string;
    headers: HarHeader[];
    cookies: HarCookie[];
    body: BodyInfo;
  };
  response: {
    headers: HarHeader[];
    cookies: HarCookie[];
    body: BodyInfo;
  };
  /** Oldest first. */
  redirects: RedirectHop[];
  truncated?: true;
}

export interface RecordedDetailsOmitted {
  v: typeof RESPONSE_DETAILS_VERSION;
  omitted: "budget";
}

export type RecordedDetails = RecordedDetailsV1 | RecordedDetailsOmitted;
