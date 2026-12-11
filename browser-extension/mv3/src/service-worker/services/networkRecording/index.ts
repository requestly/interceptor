import { tabService, TAB_SERVICE_DATA } from "../tabService";
import { CLIENT_MESSAGES, EXTENSION_MESSAGES } from "common/constants";
import { ChangeType } from "common/storage";
import { isExtensionEnabled } from "../../../utils";
import { onVariableChange, Variable } from "../../variable";
import {
  buildCompletedEntry,
  buildErrorEntry,
  buildSdkEntry,
  CorrelationData,
  NetworkHarEntry,
  resolveSdkStartAge,
  resolveSdkStartedAt,
  SdkNetworkPayload,
} from "./harBuilder";
import { GroupedRecordingSession } from "./groupedSession";
import { returnFocusToSender as focusSender } from "./returnFocus";
import { surfaceActionOnStop } from "./stopPolicy";
import type { StopReason } from "./stopPolicy";
import {
  acceptsGroupsOptIn,
  acceptsResponseDetailsOptIn,
  buildBodyCaptureStartPayload,
  buildCompleteMessages,
  buildStartReply,
  buildSubscribeMessages,
  refusesSubscriber,
  senderOrigin,
} from "./groupsPort";
import { bodyRecorderScriptFiles, pairKey, ResponseDetailsRecorder } from "./responseDetails";
import {
  addResponseDetailsListeners,
  extraHeadersAvailable,
  removeResponseDetailsListeners,
} from "./responseDetailsListeners";
import type {
  GroupsManifest,
  NetworkRecordingPortMessage,
  NewGroupResult,
  OperationResult,
  PanelGroupsView,
  RenameGroupResult,
  SimpleResult,
} from "common/networkRecordingProtocol";

// Recording config from the LTS start call. All optional.
// - maxDuration: time cap (no cap when omitted; see isOverMaxDuration).
// - maxPayloadSize: per-body cap (bytes) applied to SDK-captured request/response bodies (v2);
//   defaults to DEFAULT_MAX_PAYLOAD_SIZE when omitted.
// - fallbackUrl: where to send the user on stop if the originating LTS tab+window are both gone;
//   defaults to DEFAULT_FALLBACK_URL when omitted.
// --- Advanced settings (Chrome/Edge only; mirror the classic LTS recorder's advanced options) ---
// - disableCache: when true, wipe the HTTP cache at record start so the first load is cold and
//   requests actually hit the network (no 304/from-cache skeleton entries). The exact equivalent of
//   the browser's "Disable cache" — HTTP cache only, no Cache-Control header injection (which would
//   alter the recorded on-the-wire traffic). Start-time only. NOTE: clears the ENTIRE browser HTTP
//   cache (all sites), not just the recorded origin — Chrome ignores the origins filter for the
//   `cache` data type (see wipeOriginBrowsingData). Chrome/Edge only (browsingData feature-guarded;
//   Firefox/Safari no-op). Default false.
// - wipeServiceWorkers: when true, unregister the target origin's service workers AND clear the
//   Cache API (cacheStorage) they serve from at record start, so SW-cached responses don't bypass
//   capture. Shares the single browsingData.remove call with disableCache. Default false.
// - recordAjax: when true (default) XHR/Fetch are recorded with full request + response bodies and
//   headers via the web-sdk page script (the sole source for them, v2). When false, XHR/Fetch are
//   NOT recorded at all — suppressed from both sources (the page script isn't injected AND the
//   webRequest path drops "xmlhttprequest"). A yes/no on recording ajax, not a bodies toggle.
//   Non-ajax resources (document, image, css, js, font, media) are unaffected either way.
// - requestScope: which requests to record on the webRequest path — RequestScope.ALL (default,
//   includes iframe-originated) or RequestScope.TOP_LEVEL (only main-frame requests, frameId === 0).

// String-valued so the wire contract with LTS is just "all" / "top-level" (sent as JSON over the
// external start message). Default is ALL when omitted/unrecognized.
export enum RequestScope {
  ALL = "all",
  TOP_LEVEL = "top-level",
}

// Where the recording opens. LTS-selected; sent as a string over the external start message.
//  - TAB (default): the existing behaviour — a new tab in the current (last-focused) window.
//  - WINDOW: a dedicated new normal window.
//  - INCOGNITO: a dedicated new incognito window (requires the user to have granted the extension
//    "Allow in Incognito" — see isIncognitoAllowedCache; NOT programmatically settable).
export enum OpenMode {
  TAB = "tab",
  WINDOW = "window",
  INCOGNITO = "incognito",
}

export interface NetworkRecordingConfig {
  maxDuration?: number;
  maxPayloadSize?: number;
  fallbackUrl?: string;
  disableCache?: boolean;
  wipeServiceWorkers?: boolean;
  recordAjax?: boolean;
  requestScope?: RequestScope;
  // Where the recording opens (default TAB = existing behaviour).
  openMode?: OpenMode;
  // When true, a user-initiated stop closes the recording surface: the TAB in tab mode, the WINDOW
  // in window/incognito modes. Default false (extension default OFF; LTS sends true). Applied only
  // on reason "user".
  closeOnStop?: boolean;
  // Opt-in to grouped recording (groups, pause, move/delete/undo, manifest). Only `true` counts, and
  // only where the side panel API exists; the start reply then carries `groups: true`.
  groups?: boolean;
  // Opt-in to response details: the requested version (a literal `true` counts as 1). Accepted only
  // where extraHeaders exists; the start reply then echoes the version in use.
  responseDetails?: number | boolean;
}

// 10 MB per-body cap (bytes), LTS-overridable via config.maxPayloadSize. Sized as a "safe maximum":
// large enough that realistic API/JSON bodies are never truncated, while staying well under Chrome's
// ~32 MB chrome.runtime.sendMessage ceiling (bodies stream one-per-message) so an oversized body
// truncates gracefully (RESPONSE_TOO_LARGE flag) instead of throwing and losing the whole entry.
const DEFAULT_MAX_PAYLOAD_SIZE = 10 * 1024 * 1024;

interface NetworkRecordingState {
  targetTabId: number;
  url: string;
  startTime: number;
  config: NetworkRecordingConfig;
  // The LTS tab/window that started the recording. On stop we return focus here.
  // Both may be gone by stop time (user closed the tab/window mid-recording).
  senderTabId?: number;
  senderWindowId?: number;
  // Per-recording max-duration auto-stop timer (only set when config.maxDuration is given).
  maxDurationTimer?: ReturnType<typeof setTimeout>;
  // The window the extension CREATED for this recording (window/incognito open modes only);
  // undefined in tab mode (the tab lands in a pre-existing window we do not own). On a user-stop
  // with closeOnStop we remove this window; tab mode removes only the tab.
  createdWindowId?: number;
  // Resolved open mode, mirrored from config so the stop-time close branch is self-contained.
  openMode?: OpenMode;
  // Present only when the start opted in to groups and was accepted.
  session?: GroupedRecordingSession;
  // Present only when the start opted in to response details and was accepted.
  details?: ResponseDetailsRecorder;
  // Details recordings only: the origin that started it, the only one allowed to subscribe.
  detailsOrigin?: string;
}

// Opened only when the originating LTS tab AND its window are both gone at stop time, so the user
// lands back in an LTS context. LTS can override per-recording via config.fallbackUrl (e.g. a
// session-specific deep link); this is the default when it doesn't.
const DEFAULT_FALLBACK_URL = "https://www.browserstack.com";

const activeRecordings = new Map<number, NetworkRecordingState>();
const recordingEntries = new Map<number, NetworkHarEntry[]>();

// LTS streaming subscribers, keyed by target tabId. One LTS page may subscribe to many tabs,
// but a given recorded tab has exactly one port (one consumer per recording).
const subscriptions = new Map<number, Set<chrome.runtime.Port>>();

// In v1 the LTS port is the only data channel, so a recording is pointless once its consumer
// is gone — every entry after that is buffered for nobody. When a tab's port disconnects we
// give LTS a short window to reconnect (it dedups on _request_id, so a brief drop+reconnect is
// expected). If nobody re-subscribes within the window, the recording is stopped.
const disconnectGraceTimers = new Map<number, ReturnType<typeof setTimeout>>();
const DISCONNECT_GRACE_MS = 3_000;

// webRequest requestId -> request-start correlation data (internal only, never surfaced).
const correlationMap = new Map<string, CorrelationData>();

// Grouped recordings only: webRequest requestId -> the time its FIRST hop started, on the recording's
// clock (converted as the hop starts, so a later wall-clock step cannot move it). correlationMap is
// overwritten on every redirect hop and swept after 60 s, so a redirected or slow request would
// otherwise be filed by a later time. Cleared on completion, error, a redirect to data: and stop.
const firstSeenStarts = new Map<string, { tabId: number; startedAt: number }>();

const clearFirstSeenStarts = (tabId: number) => {
  firstSeenStarts.forEach((value, requestId) => {
    if (value.tabId === tabId) firstSeenStarts.delete(requestId);
  });
};

const NETWORK_RECORDING_PORT = "network-recording";

// Opaque, globally-unique id per entry. crypto.randomUUID() (not a counter) so ids never
// collide across a service-worker restart mid-recording — LTS dedups on _request_id across
// reconnects, and a counter would reset to 0 on restart and re-issue ids LTS already saw.
const nextRequestId = (): string => crypto.randomUUID();

// Accessed dynamically so the Firefox build (which has no sidePanel) lints clean —
// the chrome.sidePanel API surface is Chrome/Edge only. onClosed/onOpened are Chrome 142+/141+,
// so they're optional and feature-detected before use.
type PanelInfo = { path: string; tabId?: number; windowId: number };
const sidePanelApi = (chrome as any).sidePanel as
  | {
      setOptions: (opts: { tabId?: number; path?: string; enabled: boolean }) => Promise<void>;
      open: (opts: { tabId: number }) => Promise<void>;
      onClosed?: { addListener: (cb: (info: PanelInfo) => void) => void };
      onOpened?: { addListener: (cb: (info: PanelInfo) => void) => void };
    }
  | undefined;

if (sidePanelApi) {
  sidePanelApi.setOptions({ enabled: false }).catch(() => {});

  // When the recorded tab's panel is closed, show the floating reopen widget on that tab; hide it
  // again when the panel reopens. Feature-detected (Chrome 142+/141+); older Chrome just won't get
  // the widget.
  //
  // Resolve which recorded tab a panel open/close refers to. Chrome gives info.tabId only for
  // tab-specific panels; if it's absent, fall back to an active recording.
  const resolveRecordedTab = (info: PanelInfo): number | undefined => {
    if (info.tabId !== undefined && activeRecordings.has(info.tabId)) return info.tabId;
    if (info.tabId !== undefined) return undefined; // a different (non-recorded) panel
    // No tabId: pick an active recording whose tab is in this window.
    for (const [tabId] of activeRecordings) {
      // best-effort; we don't store windowId, so just take the first active recording
      return tabId;
    }
    return undefined;
  };

  sidePanelApi.onClosed?.addListener((info) => {
    const tabId = resolveRecordedTab(info);
    if (tabId !== undefined) {
      chrome.tabs.sendMessage(tabId, { action: CLIENT_MESSAGES.SHOW_NETWORK_RECORDING_WIDGET }).catch(() => {});
    }
  });

  sidePanelApi.onOpened?.addListener((info) => {
    const tabId = resolveRecordedTab(info);
    if (tabId !== undefined) {
      chrome.tabs.sendMessage(tabId, { action: CLIENT_MESSAGES.HIDE_NETWORK_RECORDING_WIDGET }).catch(() => {});
    }
  });
}

// --- Service-worker keepalive ----------------------------------------------------------------
// An open port does NOT keep an MV3 SW alive — only events/API calls reset the 30s idle timer.
// During idle gaps (user reading a page, no requests firing) the SW would die and lose the
// in-memory buffer. A ~20s API-ping interval (well under the 30s limit) keeps the SW warm for the
// whole recording, so we don't need chrome.alarms: max-duration runs off a per-recording setTimeout
// (see startNetworkRecording) and the correlation-map sweep piggybacks on the ping below.
//
// Accepted edge case: the SW can still be killed abruptly on OS sleep/wake regardless of the ping.
// While asleep nothing is being recorded, so a max-duration "overrun" is meaningless; on wake the
// next network event (onCompleted's inline isOverMaxDuration check) or the next ping stops it — a
// few seconds' delay on a fully idle tab, never lost data. Not worth an alarms permission to cover.
const KEEPALIVE_PING_MS = 20_000;
const CORRELATION_TTL_MS = 60_000;
let keepalivePingId: ReturnType<typeof setInterval> | undefined;

const sweepStaleCorrelations = () => {
  const now = Date.now();
  correlationMap.forEach((data, requestId) => {
    if (now - data.startTime > CORRELATION_TTL_MS) {
      correlationMap.delete(requestId);
    }
  });
};

const startKeepalive = () => {
  if (keepalivePingId !== undefined) return;
  keepalivePingId = setInterval(() => {
    // Any extension API call resets the SW idle timer.
    chrome.runtime.getPlatformInfo().catch(() => {});
    // Sweep orphaned correlation entries (request started, never completed/errored) so they
    // don't leak. Normal entries are deleted on completion; this is only the un-correlated tail.
    sweepStaleCorrelations();
    const now = Date.now();
    activeRecordings.forEach((recording) => recording.details?.sweep(now));
  }, KEEPALIVE_PING_MS);
};

const stopKeepaliveIfIdle = () => {
  if (activeRecordings.size > 0) return;
  if (keepalivePingId !== undefined) {
    clearInterval(keepalivePingId);
    keepalivePingId = undefined;
  }
};
// -------------------------------------------------------------------------------------------

// --- Request/response correlation -----------------------------------------------------------
// A HAR entry needs request-side data (start time, request headers) AND response-side data
// (status, response headers, timing), but those arrive on two different webRequest events. We
// stitch them via correlationMap, keyed by the browser's details.requestId (NOT the LTS-facing
// _request_id — that's a separate per-entry UUID):
//   1. onBeforeSendHeaders  → store { startTime, requestHeaders } keyed by requestId.
//   2. onCompleted/onError  → look up + delete that entry (one-shot), merge with response data
//      into one HAR entry via buildCompletedEntry/buildErrorEntry.
//   3. Cache hits have no onBeforeSendHeaders → correlation is undefined; the builder falls back
//      to details.timeStamp + empty request headers. Expected, not an error.
//   4. Orphans (started, never completed/errored — cancelled, navigated away) are swept by the
//      CORRELATION_TTL_MS pass in the keepalive ping.
//
// XHR/Fetch ("xmlhttprequest" is the resource type for both) are NEVER recorded via the webRequest
// path — this guard always suppresses them there:
//   - recordAjax !== false (default): they're captured by the web-sdk Network interceptor (the
//     document_start MAIN-world body-recorder content scripts), which carries headers AND bodies.
//     Single source, no correlation needed.
//   - recordAjax === false: the SDK body-recorder scripts are NOT registered (see
//     registerBodyRecorderScripts), and we still suppress them here — so xhr/fetch are not recorded
//     AT ALL. "Record Ajax Requests" is a yes/no on recording them, not a bodies-vs-no toggle.
// Either way, webRequest must not emit an xhr/fetch entry, so this predicate ignores recordAjax.
const isAjaxRequest = (type: chrome.webRequest.ResourceType): boolean => type === "xmlhttprequest";

// requestScope "top-level": drop sub-frame (iframe-originated) requests on the webRequest path.
// frameId 0 is the main frame. The SDK (xhr/fetch) path needs no equivalent guard: the body-recorder
// content scripts register without allFrames (main frame only), so SDK-sourced entries are inherently
// top-level-only.
const isExcludedByScope = (recording: NetworkRecordingState, frameId: number): boolean =>
  recording.config.requestScope === RequestScope.TOP_LEVEL && frameId !== 0;

// Grouped recordings only. onBeforeRequest comes before the headers stage (which can wait on a
// connection), so a request that started during a pause is not dated by when its headers were ready.
const onBeforeRequest = (details: chrome.webRequest.WebRequestBodyDetails) => {
  const recording = activeRecordings.get(details.tabId);
  if (!recording?.session) return;
  if (isAjaxRequest(details.type)) return;
  if (isExcludedByScope(recording, details.frameId)) return;
  if (!firstSeenStarts.has(details.requestId)) {
    firstSeenStarts.set(details.requestId, {
      tabId: details.tabId,
      startedAt: recording.session.fromWallClock(details.timeStamp),
    });
  }
};

// Chrome reports nothing after a redirect to a data: URL, so that request never completes or errors.
const onBeforeRedirect = (details: chrome.webRequest.WebRedirectionResponseDetails) => {
  if (details.redirectUrl.startsWith("data:")) firstSeenStarts.delete(details.requestId);
};

const onBeforeSendHeaders = (details: chrome.webRequest.WebRequestHeadersDetails) => {
  const recording = activeRecordings.get(details.tabId);
  if (!recording) return;
  if (isAjaxRequest(details.type)) return; // xhr/fetch never recorded via webRequest (SDK source, or recordAjax off)
  if (isExcludedByScope(recording, details.frameId)) return; // top-level scope: skip sub-frame requests
  correlationMap.set(details.requestId, {
    startTime: details.timeStamp,
    requestHeaders: details.requestHeaders,
  });
};

// maxDuration is optional with no default — when LTS omits it there is no time cap, and the
// recording runs until the user stops it, the tab closes, or the LTS port disconnects (grace).
const isOverMaxDuration = (recording: NetworkRecordingState): boolean =>
  recording.config.maxDuration !== undefined && Date.now() - recording.startTime > recording.config.maxDuration;

const onRequestCompleted = (details: chrome.webRequest.WebResponseCacheDetails) => {
  const recording = activeRecordings.get(details.tabId);
  if (!recording) return;

  // Prompt auto-stop on a busy page; the per-recording setTimeout is the backstop for a quiet page.
  if (isOverMaxDuration(recording)) {
    stopNetworkRecording(details.tabId, "max-duration");
    return;
  }

  if (isAjaxRequest(details.type)) return; // xhr/fetch never recorded via webRequest (SDK source, or recordAjax off)
  if (isExcludedByScope(recording, details.frameId)) {
    correlationMap.delete(details.requestId); // top-level scope: drop sub-frame request, clear any correlation
    return;
  }

  const correlation = correlationMap.get(details.requestId);
  correlationMap.delete(details.requestId);
  const startedAt = takeStartedAt(recording, details.requestId, correlation?.startTime ?? details.timeStamp);

  const entry = buildCompletedEntry(details, correlation, nextRequestId());
  recordEntry(details.tabId, recording, entry, startedAt, (recorder, groupId) =>
    recorder.holdWebRequest(entry, groupId, details.requestId)
  );
};

const IGNORED_ERRORS = new Set(["net::ERR_CACHE_MISS", "net::ERR_ABORTED", "net::ERR_BLOCKED_BY_CLIENT"]);

const onRequestError = (details: chrome.webRequest.WebResponseErrorDetails) => {
  const recording = activeRecordings.get(details.tabId);
  if (!recording) return;

  if (isAjaxRequest(details.type)) return; // xhr/fetch never recorded via webRequest (SDK source, or recordAjax off)
  if (isExcludedByScope(recording, details.frameId)) {
    correlationMap.delete(details.requestId); // top-level scope: drop sub-frame request, clear any correlation
    return;
  }

  const correlation = correlationMap.get(details.requestId);
  correlationMap.delete(details.requestId);
  const startedAt = takeStartedAt(recording, details.requestId, correlation?.startTime ?? details.timeStamp);

  if (IGNORED_ERRORS.has(details.error)) return;

  const entry = buildErrorEntry(details, correlation, nextRequestId(), details.error);
  recordEntry(details.tabId, recording, entry, startedAt, (recorder, groupId) =>
    recorder.holdWebRequest(entry, groupId, details.requestId)
  );
};

// Time a webRequest request started, for filing it into a group. Consumes the first-hop stamp; a
// wall-clock fallback is put on the recording's clock here.
const takeStartedAt = (recording: NetworkRecordingState, requestId: string, fallback: number): number => {
  const first = firstSeenStarts.get(requestId);
  firstSeenStarts.delete(requestId);
  if (first) return first.startedAt;
  return recording.session ? recording.session.fromWallClock(fallback) : fallback;
};

/**
 * Single funnel for every captured entry (webRequest and SDK). A grouped recording files the entry by
 * the time it STARTED: a request that started during a pause is dropped here, so it is never stored,
 * delivered or counted. A flat recording stores and delivers it as before.
 *
 * A response-details recording files and stores the entry here too, so ids, timing, order and the
 * manifest are those of a recording without details; only delivery waits in the recorder's
 * in-order hold, which attaches `_details` on release.
 */
const recordEntry = (
  tabId: number,
  recording: NetworkRecordingState,
  entry: NetworkHarEntry,
  startedAt: number,
  hold?: (recorder: ResponseDetailsRecorder, groupId: string | undefined) => void
) => {
  let groupId: string | undefined;
  if (recording.session) {
    const filed = recording.session.file(entry._request_id as string, startedAt);
    if (filed === null) return;
    groupId = filed;
  }
  recordingEntries.get(tabId)?.push(entry);
  if (recording.details && hold) {
    hold(recording.details, groupId);
    return;
  }
  deliverEntry(tabId, entry, groupId);
};

/** Deliver a captured entry to the internal sidepanel and any subscribed LTS ports. */
const deliverEntry = (tabId: number, entry: NetworkHarEntry, groupId?: string) => {
  // Internal sidepanel (fire-and-forget; panel may be closed). groupId rides on this message only:
  // the HAR entry and the port message never carry it.
  chrome.runtime
    .sendMessage({
      action: CLIENT_MESSAGES.NETWORK_EVENT_CAPTURED,
      entry,
      tabId,
      ...(groupId !== undefined ? { groupId } : {}),
    })
    .catch(() => {});

  // External LTS subscribers.
  const subs = subscriptions.get(tabId);
  subs?.forEach((port) => {
    try {
      port.postMessage({ type: "entry", entry });
    } catch {
      // Port died between events; onDisconnect will clean it up.
    }
  });
};

/**
 * v2: an XHR/Fetch body+headers captured by the SDK page script (networkBodyRecorder) arrives
 * here via the content-script relay. These are the SOLE source for xhr/fetch (webRequest is
 * hard-suppressed for them), so we just build the HAR entry and feed the same buffer + stream
 * path as v1 — no correlation. `tabId` comes from the message sender.
 */
export const onNetworkBodyCaptured = (
  tabId: number | undefined,
  payload: SdkNetworkPayload | undefined,
  frameId?: number,
  documentUrl?: string
) => {
  if (tabId === undefined || !payload) return;
  const recording = activeRecordings.get(tabId);
  if (!recording) return; // not recording this tab (stale page script / race)

  // Defensive record-scope guard. The body-recorder is registered main-frame-only, so SDK entries
  // are inherently top-level today — but if allFrames is ever added to registerBodyRecorderScripts,
  // this keeps requestScope "top-level" honest by dropping iframe-originated (frameId !== 0) bodies.
  if (recording.config.requestScope === RequestScope.TOP_LEVEL && frameId !== undefined && frameId !== 0) {
    return;
  }

  const holdPage = (entry: NetworkHarEntry, startedAt: number) => (
    recorder: ResponseDetailsRecorder,
    groupId: string | undefined
  ) =>
    recorder.holdPage(entry, groupId, {
      api: payload.api,
      key: pairKey(payload.method, payload.url, documentUrl),
      startedAt,
      requestBody: payload.requestBodyDetails,
    });

  if (recording.session) {
    const startedAt = resolveSdkStartedAt(payload);
    const filedAt = recording.session.msAgo(resolveSdkStartAge(payload, startedAt));
    const entry = buildSdkEntry(payload, nextRequestId(), startedAt);
    recordEntry(tabId, recording, entry, filedAt, holdPage(entry, startedAt));
    return;
  }

  const entry = buildSdkEntry(payload, nextRequestId());
  recordEntry(tabId, recording, entry, Date.now(), holdPage(entry, resolveSdkStartedAt(payload)));
};

/** Tell the side panel a recording ended and why, so it can flip to a stopped state with the
 *  right banner. Fire-and-forget — the panel may already be closed. */
const notifyPanelEnded = (tabId: number, reason: StopReason) => {
  chrome.runtime
    .sendMessage({
      action: CLIENT_MESSAGES.NETWORK_RECORDING_ENDED,
      tabId,
      reason,
    })
    .catch(() => {});
};

const postToPorts = (tabId: number, messages: NetworkRecordingPortMessage[]) => {
  subscriptions.get(tabId)?.forEach((port) => {
    messages.forEach((message) => {
      try {
        port.postMessage(message);
      } catch {
        // Port died between events; onDisconnect will clean it up.
      }
    });
  });
};

/** Signal subscribed LTS ports that a recording has ended. A grouped recording sends its final
 *  manifest strictly before `complete` (the FE closes the port on complete). The consumer then
 *  fetches the summary via getNetworkRecordingSummary. */
const streamCompleteToPorts = (tabId: number, manifest?: GroupsManifest) => {
  postToPorts(tabId, buildCompleteMessages(manifest));
};

const addWebRequestListeners = () => {
  if (!chrome.webRequest.onBeforeRequest.hasListener(onBeforeRequest)) {
    chrome.webRequest.onBeforeRequest.addListener(onBeforeRequest, { urls: ["<all_urls>"] });
  }
  if (!chrome.webRequest.onBeforeRedirect.hasListener(onBeforeRedirect)) {
    chrome.webRequest.onBeforeRedirect.addListener(onBeforeRedirect, { urls: ["<all_urls>"] });
  }
  if (!chrome.webRequest.onBeforeSendHeaders.hasListener(onBeforeSendHeaders)) {
    chrome.webRequest.onBeforeSendHeaders.addListener(onBeforeSendHeaders, { urls: ["<all_urls>"] }, [
      "requestHeaders",
    ]);
  }
  if (!chrome.webRequest.onCompleted.hasListener(onRequestCompleted)) {
    chrome.webRequest.onCompleted.addListener(onRequestCompleted, { urls: ["<all_urls>"] }, ["responseHeaders"]);
  }
  if (!chrome.webRequest.onErrorOccurred.hasListener(onRequestError)) {
    chrome.webRequest.onErrorOccurred.addListener(onRequestError, { urls: ["<all_urls>"] });
  }
};

const removeWebRequestListeners = () => {
  chrome.webRequest.onBeforeRequest.removeListener(onBeforeRequest);
  chrome.webRequest.onBeforeRedirect.removeListener(onBeforeRedirect);
  chrome.webRequest.onBeforeSendHeaders.removeListener(onBeforeSendHeaders);
  chrome.webRequest.onCompleted.removeListener(onRequestCompleted);
  chrome.webRequest.onErrorOccurred.removeListener(onRequestError);
};

const isValidUrl = (url: string): boolean => {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
};

// Advanced settings: clear cache / service workers for the recorded origin at record start, so the
// load is cold and SW-cached responses don't bypass capture. Chrome/Edge only — Firefox/Safari lack
// chrome.browsingData, so the feature-detect early-return makes this a clean no-op there.
//
// Coalesces both flags into ONE browsingData.remove call:
//   disableCache       → { cache }                       (HTTP cache only — the "Disable cache" equivalent)
//   wipeServiceWorkers → { serviceWorkers, cacheStorage } (the SW and the Cache API it serves from)
//
// SCOPE CAVEAT: we pass origins:[origin], but Chrome applies that filter ONLY to serviceWorkers /
// cacheStorage — it IGNORES origins for the `cache` data type. So disableCache clears the ENTIRE
// browser HTTP cache (all sites), not just the recorded origin. Origin-only HTTP-cache clearing is
// not achievable via the browsingData API. Acceptable here: it's opt-in, a momentary record-start
// action, and reachable only from trusted first-party BrowserStack/LTS pages.
//
// CRITICAL: fire-and-forget — NEVER awaited. startNetworkRecording must stay synchronous up to
// chrome.tabs.create so chrome.sidePanel.open() keeps its user gesture; an await here would break it.
// Start-time only (no teardown — the browser owns this state). Failures are swallowed (best-effort,
// like the body-recorder script registration); a cache wipe that doesn't land just means a few warm-cache entries.
const wipeOriginBrowsingData = (url: string, config: NetworkRecordingConfig) => {
  const remove = (chrome as any).browsingData?.remove;
  if (typeof remove !== "function") return; // Firefox/Safari: no browsingData → no-op

  const dataToRemove: chrome.browsingData.DataTypeSet = {};
  if (config.disableCache) dataToRemove.cache = true;
  if (config.wipeServiceWorkers) {
    dataToRemove.serviceWorkers = true;
    dataToRemove.cacheStorage = true;
  }
  if (Object.keys(dataToRemove).length === 0) return; // neither flag set → nothing to wipe

  let origin: string;
  try {
    origin = new URL(url).origin; // url already passed isValidUrl (http/https), so this won't throw
  } catch {
    return;
  }

  Promise.resolve(remove.call((chrome as any).browsingData, { origins: [origin] }, dataToRemove)).catch(() => {});
};

const cancelDisconnectGrace = (tabId: number) => {
  const timer = disconnectGraceTimers.get(tabId);
  if (timer !== undefined) {
    clearTimeout(timer);
    disconnectGraceTimers.delete(tabId);
  }
};

const removePortFromAllSubscriptions = (port: chrome.runtime.Port) => {
  subscriptions.forEach((ports, tabId) => {
    if (!ports.delete(port)) return;
    if (ports.size > 0) return;
    subscriptions.delete(tabId);

    // The consumer for an active recording just vanished. Hold a short grace window for a
    // reconnect; if none arrives, stop the recording (its data channel is gone).
    if (!activeRecordings.has(tabId) || disconnectGraceTimers.has(tabId)) return;
    const timer = setTimeout(() => {
      disconnectGraceTimers.delete(tabId);
      if (subscriptions.get(tabId)?.size) return; // reconnected in the meantime
      if (activeRecordings.has(tabId)) stopNetworkRecording(tabId, "connection-lost");
    }, DISCONNECT_GRACE_MS);
    disconnectGraceTimers.set(tabId, timer);
  });
};

/**
 * LTS connects a long-lived port (`network-recording`) and subscribes to a target tab.
 * On subscribe we ack, synchronously backfill the buffer (entries from t=0), then register
 * the port for live entries. Because the backfill is synchronous (no await), no live
 * onCompleted can interleave, so there is no gap or duplicate. Entries still held for their
 * details are left out of the backfill; they reach the port live, with `_details`, on release.
 */
export const initNetworkRecordingPort = () => {
  // Defensive: on SW startup activeRecordings is always empty (no rehydration), so any body-recorder
  // content scripts still registered from a prior SW session that died without teardown are orphans
  // injecting into every browsed tab. Clear them. A live recording re-registers via
  // registerBodyRecorderScripts on its next start.
  unregisterBodyRecorderScripts();

  chrome.runtime.onConnectExternal.addListener((port) => {
    if (port.name !== NETWORK_RECORDING_PORT) return;

    port.onMessage.addListener((msg: { action?: string; targetTabId?: number }) => {
      const tabId = msg?.targetTabId;
      if (typeof tabId !== "number") return;

      if (msg.action === "subscribe") {
        // Reject subscriptions to tabs that were never recorded, so LTS can tell a bad
        // targetTabId from a genuinely-empty recording. A grouped recording that already stopped
        // still answers from its retained manifest (a flat summary has none, so it is rejected).
        const retained = recentSummaries.get(tabId);
        const retainedManifest = retained?.manifest;
        if (!activeRecordings.has(tabId) && !recordingEntries.has(tabId) && !retainedManifest) {
          port.postMessage({ type: "error", error: `No recording for tab ${tabId}` });
          return;
        }
        const recording = activeRecordings.get(tabId);
        const boundOrigin = recording ? recording.detailsOrigin : retained && retainedDetailsOrigins.get(retained);
        if (refusesSubscriber(boundOrigin, senderOrigin(port.sender))) {
          port.postMessage({ type: "error", error: `Recording for tab ${tabId} was started by another origin` });
          return;
        }

        // Ack, backfill, then (grouped only) state and the analytics backlog, then register — all
        // synchronous, no await in between. A recording that already ended is followed by its
        // manifest and `complete`, and the port is not registered since nothing else will follow.
        const buffered = recordingEntries.get(tabId) || [];
        const held = recording?.details;
        const entries = held ? buffered.filter((entry) => !held.isHeld(entry)) : buffered;
        const messages = recording?.session
          ? recording.session.subscribeMessages(entries)
          : buildSubscribeMessages({
              targetTabId: tabId,
              entries,
              active: !!recording,
              retainedManifest,
            });
        messages.forEach((message) => port.postMessage(message));
        if (!recording) return;

        if (!subscriptions.has(tabId)) subscriptions.set(tabId, new Set());
        subscriptions.get(tabId)!.add(port);
        cancelDisconnectGrace(tabId); // a reconnect within the grace window keeps the recording alive
      } else if (msg.action === "unsubscribe") {
        subscriptions.get(tabId)?.delete(port);
        if (subscriptions.get(tabId)?.size === 0) subscriptions.delete(tabId);
      }
    });

    port.onDisconnect.addListener(() => removePortFromAllSubscriptions(port));
  });
};

// --- v2 body capture: inject the web-sdk Network interceptor into the recorded tab ----------
// The web-sdk UMD exposes the global `Requestly` (incl. Network); networkBodyRecorder.ps.js uses
// it. Both run MAIN-world at document_start.
//
// Injection-timing-race fix: previously we injected imperatively via executeScript from
// webNavigation.onCommitted, which fires AFTER the document commits and its early scripts run — so
// an SPA's bootstrap requests fired before the interceptor was armed and their bodies were lost
// (breaking LTS auto-correlation, which needs those bootstrap response IDs). We now register both
// scripts as document_start MAIN-world CONTENT SCRIPTS (registerContentScripts) for the duration of
// the recording, mirroring the always-on ajaxRequestInterceptor (clientHandler.ts). That guarantees
// they load before the page's own scripts on every navigation. The page script arms the interceptor
// synchronously and buffers captures from t=0 (see networkBodyRecorder.js); the START signal only
// delivers the resolved caps and flushes the buffer to live.
//
// registerContentScripts is URL-pattern scoped (no tabId), so while registered the scripts inject
// into every browsed tab. That's harmless: a non-recorded tab buffers and never flushes (no START),
// and the SW's onNetworkBodyCaptured drops captures whose tabId isn't an active recording. The
// scripts are unregistered once the last recording stops.

// One registered content script bundling the UMD + recorder (ordered js array), so the UMD is
// guaranteed evaluated before the recorder reads the global `Requestly`.
const BODY_RECORDER_SCRIPT_ID = "network-recording-body-recorder";

// The files are read from activeRecordings after each await, so the last call to land matches the
// recordings active by then: the request body copier joins on the first details start and leaves on
// the last details stop. False when nothing is registered.
const updateBodyRecorderFiles = async (): Promise<boolean> => {
  const existing = await chrome.scripting.getRegisteredContentScripts({ ids: [BODY_RECORDER_SCRIPT_ID] });
  if (!existing.length) return false;
  const js = bodyRecorderScriptFiles(activeRecordings.values());
  if (existing[0].js?.join() !== js.join()) {
    await chrome.scripting.updateContentScripts([{ id: BODY_RECORDER_SCRIPT_ID, js }]);
  }
  return true;
};

// Registered while ≥1 recording with recordAjax !== false is active. Idempotent: getRegistered →
// register only the missing ids, so a second concurrent recording doesn't double-register.
const registerBodyRecorderScripts = async () => {
  try {
    if (await updateBodyRecorderFiles()) return; // already registered (another concurrent recording)
    // ONE registration with both files in order: the UMD MUST evaluate before the recorder reads the
    // global `Requestly`. Multiple files in a single RegisteredContentScript.js array run in array
    // order, in the same injection — so this guarantees Requestly is defined when the recorder runs.
    // (Two separate registrations did NOT guarantee cross-script order, which left `Requestly
    // present? false` and forced a late retry that missed early requests.)
    await chrome.scripting.registerContentScripts([
      {
        id: BODY_RECORDER_SCRIPT_ID,
        js: bodyRecorderScriptFiles(activeRecordings.values()),
        world: "MAIN",
        runAt: "document_start",
        matches: ["http://*/*", "https://*/*"],
        // No rehydration of recordings across SW restarts, so don't persist; cleaned up on SW init.
        persistAcrossSessions: false,
      },
    ]);
  } catch {
    // Best-effort: if registration fails (e.g. id already present from a race), body capture
    // degrades but the recording continues. webRequest still covers non-xhr/fetch.
  }
};

const unregisterBodyRecorderScripts = async () => {
  try {
    await chrome.scripting.unregisterContentScripts({ ids: [BODY_RECORDER_SCRIPT_ID] });
  } catch {
    // Already unregistered / never registered — ignore.
  }
};

const sendBodyCaptureSignal = (tabId: number, action: string) => {
  const recording = activeRecordings.get(tabId);
  const payload =
    action === EXTENSION_MESSAGES.START_NETWORK_BODY_CAPTURE
      ? buildBodyCaptureStartPayload(recording?.config.maxPayloadSize, recording?.details?.version)
      : undefined;
  // Relayed by the client content script → page (source "requestly:extension").
  chrome.tabs.sendMessage(tabId, { action, payload }).catch(() => {});
};

/**
 * Pull-based START handshake. The page body-recorder posts NETWORK_BODY_RECORDER_READY once it has
 * armed the interceptor and attached its message listener; this replies with START (resolved caps),
 * which flushes the page's pre-START buffer (the bootstrap requests) and flips it to live.
 *
 * Why pull, not push: previously START was sent on chrome.webNavigation.onCommitted, which fires
 * before the content-script relay is guaranteed to be listening — so START was dropped and the
 * buffer never flushed (0 entries reached the panel). The page asking for START when it's actually
 * ready removes that race entirely (and is the same "START only after the recorder is set up"
 * guarantee the original post-injection sendBodyCaptureSignal had).
 *
 * DELIVERY DEPENDENCY (known limitation): READY (page→here) and START (here→page) both ride the
 * client content-script relay (content-scripts/client/index.ts → initPageScriptMessageListener),
 * which attaches only on HTML top documents and only while the extension is enabled. For a recorded
 * tab whose top document is NOT HTML (a raw JSON/XML/no-doctype URL), the relay never attaches:
 * READY is never delivered, START never arrives, and xhr/fetch BODIES are not captured for that tab
 * (the page buffers and gives up after its ~6s READY-retry window). webRequest still captures
 * non-xhr/fetch skeletons. This is acceptable because LTS records web applications (HTML pages), not
 * raw non-HTML endpoints. If that assumption ever changes, add an SW-side arming watchdog (expect a
 * READY within ~8s of navigating; if none, surface a degraded state to the panel) — deliberately
 * NOT added now to avoid machinery for a case real LTS targets don't hit.
 */
export const onBodyRecorderReady = (tabId: number | undefined) => {
  if (tabId === undefined) return;
  const recording = activeRecordings.get(tabId);
  if (!recording) return; // not a recorded tab (scripts inject broadly; only recorded tabs get START)
  if (recording.config.recordAjax === false) return; // ajax recording off → never arm emission
  sendBodyCaptureSignal(tabId, EXTENSION_MESSAGES.START_NETWORK_BODY_CAPTURE);
};

// Synchronously-readable copy of IS_EXTENSION_ENABLED, so startNetworkRecording can reject a start
// while the extension is off WITHOUT an async storage read — an await there would push
// sidePanel.open() past its user-gesture window and the panel would never open. Seeded at init and
// kept fresh via onVariableChange (the same cache pattern clientHandler uses). Optimistic default
// (true) covers the tiny window before the seed resolves; the SW seeds long before any LTS call.
let isExtensionEnabledCache = true;

/**
 * Seed the enabled cache and stop every active recording if the extension is turned off
 * mid-recording. The recorder's webRequest listeners are independent of the extension-enabled flag,
 * so without this a recording would keep capturing while the UI says "disabled". Each stop runs the
 * normal teardown — LTS gets `complete` + a fetchable summary, the panel shows the disabled banner.
 */
export const initNetworkRecordingExtensionToggleListener = async () => {
  isExtensionEnabledCache = await isExtensionEnabled();
  onVariableChange<boolean>(
    Variable.IS_EXTENSION_ENABLED,
    (enabled) => {
      isExtensionEnabledCache = enabled;
      if (enabled) return;
      // Snapshot keys first — stopNetworkRecording mutates activeRecordings while we iterate.
      Array.from(activeRecordings.keys()).forEach((tabId) => stopNetworkRecording(tabId, "extension-disabled"));
    },
    // Catch CREATED too: the flag is lazily stored, so the first time the user disables it the
    // write is a CREATED change (no prior value), which the default MODIFIED-only filter drops.
    [ChangeType.MODIFIED, ChangeType.CREATED]
  );
};

// Synchronously-readable copy of chrome.extension.isAllowedIncognitoAccess(), needed because
// startNetworkRecording must reject an incognito start WITHOUT an await (an await forfeits the
// sidePanel.open() user gesture, same constraint as isExtensionEnabledCache). There is no change
// event for incognito access, so we (re)seed this at SW init AND on every getExtensionMetadata
// external call (LTS's pre-flight), which keeps it fresh right before a start.
let isIncognitoAllowedCache = false;

/**
 * Seed/refresh the incognito-allowed cache. Called at SW init and on each metadata pre-flight.
 * Best-effort: on any error the cache stays false, so incognito is treated as NOT allowed — we
 * never silently open a normal window when the user asked for incognito.
 */
export const refreshIncognitoAllowedCache = async (): Promise<boolean> => {
  isIncognitoAllowedCache = await new Promise<boolean>((resolve) => {
    try {
      const api = (chrome as any).extension?.isAllowedIncognitoAccess;
      if (typeof api !== "function") {
        resolve(false);
        return;
      }
      api((allowed: boolean) => resolve(!!allowed));
    } catch {
      resolve(false);
    }
  });
  return isIncognitoAllowedCache;
};

// Firefox exposes sidebarAction only on the `browser.*` namespace, not the `chrome` alias.
const firefoxSidebar = (globalThis as any).browser?.sidebarAction as { open?: () => Promise<void> } | undefined;

const openPanel = (tabId: number) => {
  if (sidePanelApi) {
    // Chrome / Edge: per-tab side panel. Pass targetTabId in the path so the panel binds to THIS
    // recording deterministically — it must not infer its tab from tabs.query({active:true}),
    // which mis-binds when multiple tabs are recording concurrently.
    sidePanelApi.setOptions({
      tabId,
      path: `sidepanel/network-recording/index.html?tabId=${tabId}`,
      enabled: true,
    });
    sidePanelApi.open({ tabId }).catch(() => {});
  } else if (firefoxSidebar?.open) {
    // Firefox: global sidebar (auto-open validated on FF 151, no user gesture needed).
    firefoxSidebar.open().catch(() => {});
  }
  // Safari / other: no panel API → no-op (capture + streaming still work).
};

/**
 * Reopen the panel for a recorded tab on request from the floating widget (the panel was closed).
 * NOTE: sidePanel.open() requires a live user gesture; the widget-click → content-script →
 * runtime.sendMessage → here hop loses it, so Chrome may reject this open(). First-pass to verify
 * empirically — if it doesn't open, the reopen path needs a different mechanism.
 */
export const reopenNetworkRecordingPanel = (tabId: number | undefined) => {
  if (tabId === undefined || !activeRecordings.has(tabId)) return;
  openPanel(tabId);
};

/**
 * Start a network recording in a fresh tab.
 *
 * THE about:blank HACK — read before changing the tab-creation order. Two hard constraints collide:
 *
 *   (A) chrome.sidePanel.open() requires a live USER GESTURE and must be called synchronously within
 *       the gesture's call stack. The gesture comes from the LTS chrome.runtime.sendMessage and
 *       survives exactly ONE async hop — the chrome.tabs.create callback — as long as nothing is
 *       `await`ed before openPanel(). Any await before it forfeits the gesture and the panel never
 *       opens (verified: the CLIENT_PAGE_LOADED backstop can't open it either, since that's a
 *       gesture-less programmatic message).
 *
 *   (B) The v2 body-recorder content scripts (web-sdk UMD + networkBodyRecorder) must be REGISTERED
 *       (chrome.scripting.registerContentScripts, an async call we must await) BEFORE the recorded
 *       URL starts loading — otherwise the SPA's bootstrap requests fire before the fetch/XHR
 *       interceptor is armed and their response bodies are lost (the injection-timing race; LTS
 *       auto-correlation then chains 0 rows because the IDs live in those missed responses).
 *
 * (A) needs NO await before the open; (B) needs an await before the load. Mutually exclusive on one
 * tab created directly at the URL. The resolution: create the tab at **about:blank** first.
 *   1. about:blank loads instantly and does NOT consume the gesture, so openPanel() in the
 *      tabs.create callback still succeeds (constraint A satisfied).
 *   2. The real URL has NOT started loading, so we can await registerBodyRecorderScripts() AFTER
 *      openPanel/resolve, then chrome.tabs.update(tabId, {url}) to navigate — the scripts are now in
 *      place for that navigation's document_start (constraint B satisfied).
 *   3. Because the recorded URL only ever loads ONCE (the post-registration navigation), nothing is
 *      captured twice — no webRequest/SDK double-send. (A reload-after-load approach would have
 *      double-counted the webRequest-sourced doc/js/css/img entries; about:blank avoids that.)
 *
 * COST / SUPPRESSION: the about:blank commit fires the SW's various webNavigation.onCommitted /
 * page-load handlers against a URL the extension has no host access to ("about:blank"), which would
 * otherwise log "Cannot access contents of url about:blank" / "Receiving end does not exist" noise.
 * Those handlers are guarded to skip non-http(s) URLs (see clientHandler.ts and below). Our own
 * networkRecording onCommitted/CLIENT_PAGE_LOADED paths are inert on about:blank too: the body
 * recorder isn't registered for it (registered after), and capture is no-op until the page posts
 * READY (which the about:blank document never does).
 */
// Create the about:blank recording surface for the given open mode and hand back its tab (and, for
// window/incognito modes, its window id) in a single async hop — so the caller's openPanel() runs
// inside that one callback with the sidePanel.open() user gesture still intact. chrome.windows.create
// is a single async hop just like chrome.tabs.create, so the gesture SHOULD survive identically
// (verify on a real build; if the panel fails to open the capture still runs — incognito degrades
// gracefully via the injected floating widget / LTS-driven stop).
const createRecordingSurface = (
  openMode: OpenMode,
  onCreated: (created: { tabId: number; windowId?: number } | null, error?: string) => void
) => {
  if (openMode === OpenMode.WINDOW || openMode === OpenMode.INCOGNITO) {
    chrome.windows.create({ url: "about:blank", focused: true, incognito: openMode === OpenMode.INCOGNITO }, (win) => {
      const tab = win?.tabs?.[0];
      if (chrome.runtime.lastError || !win?.id || !tab?.id) {
        onCreated(null, chrome.runtime.lastError?.message || "Failed to create window");
        return;
      }
      onCreated({ tabId: tab.id, windowId: win.id });
    });
    return;
  }
  chrome.tabs.create({ url: "about:blank" }, (tab) => {
    if (chrome.runtime.lastError || !tab?.id) {
      onCreated(null, chrome.runtime.lastError?.message || "Failed to create tab");
      return;
    }
    onCreated({ tabId: tab.id });
  });
};

export const startNetworkRecording = async (
  url: string,
  config: NetworkRecordingConfig = {},
  sender?: { tabId?: number; windowId?: number; origin?: string }
): Promise<{
  success: boolean;
  targetTabId?: number;
  error?: string;
  code?: string;
  openedMode?: OpenMode;
  groups?: true;
  responseDetails?: number;
}> => {
  // Reject a start while the extension is off, so the UI never says "disabled" with a live
  // recording. Read from the in-memory cache (NOT an await).
  if (!isExtensionEnabledCache) {
    return {
      success: false,
      error: "Requestly extension is disabled. Enable it to start a recording.",
    };
  }

  if (!url || !isValidUrl(url)) {
    return { success: false, error: "Invalid URL. Must be a valid http or https URL." };
  }

  const openMode = config.openMode ?? OpenMode.TAB;

  // Grouped recording needs the side panel (Chrome/Edge); Firefox and Safari stay flat. Decided here,
  // synchronously, so the reply can acknowledge it.
  const groupsEnabled = acceptsGroupsOptIn(config, !!sidePanelApi);
  const responseDetailsVersion = acceptsResponseDetailsOptIn(config, extraHeadersAvailable());

  // Incognito is gated by the user's "Allow in Incognito" toggle (chrome://extensions), which is
  // NOT programmatically settable. Reject synchronously (NO await — it would forfeit the
  // sidePanel.open() gesture) from the seeded cache; NEVER silently fall back to a normal window.
  if (openMode === OpenMode.INCOGNITO && !isIncognitoAllowedCache) {
    return {
      success: false,
      code: "INCOGNITO_NOT_ALLOWED",
      error:
        'Requestly is not allowed in Incognito. Open chrome://extensions, enable "Allow in Incognito" for Requestly, then start the recording again.',
    };
  }

  return new Promise((resolve) => {
    // Create the recording surface at about:blank FIRST (tab, or window/incognito window per
    // openMode). about:blank keeps the synchronous gesture path to sidePanel.open() intact (it
    // loads instantly and does NOT consume the gesture) AND means the recorded URL hasn't started
    // loading yet — so we register the document_start body-recorder scripts and ONLY THEN navigate,
    // guaranteeing the interceptor arms before the page's first request. Because the real URL never
    // loads pre-registration, nothing is captured twice (no double-send on reload).
    createRecordingSurface(openMode, (created, surfaceError) => {
      if (!created) {
        // windows.create({incognito:true}) can still fail at create time under an enterprise policy
        // that disables incognito, even when isAllowedIncognitoAccess() is true.
        const code = openMode === OpenMode.INCOGNITO ? "INCOGNITO_DISABLED_BY_POLICY" : undefined;
        resolve({
          success: false,
          error: surfaceError || "Failed to create recording surface",
          ...(code ? { code } : {}),
        });
        return;
      }
      const tabId = created.tabId;
      const startTime = Date.now();

      const state: NetworkRecordingState = {
        targetTabId: tabId,
        url,
        startTime,
        // Resolve maxPayloadSize to its default now so the body page script (v2) can read a
        // concrete cap off state without re-defaulting. maxDuration stays undefined = no cap.
        config: { ...config, maxPayloadSize: config.maxPayloadSize ?? DEFAULT_MAX_PAYLOAD_SIZE },
        senderTabId: sender?.tabId,
        senderWindowId: sender?.windowId,
        createdWindowId: created.windowId,
        openMode,
        session: groupsEnabled
          ? new GroupedRecordingSession(tabId, startTime, {
              post: (messages) => postToPorts(tabId, messages),
              notifyPanel: (view) =>
                chrome.runtime
                  .sendMessage({ action: CLIENT_MESSAGES.NETWORK_RECORDING_GROUPS_CHANGED, tabId, view })
                  .catch(() => {}),
            })
          : undefined,
      };
      if (responseDetailsVersion) {
        state.detailsOrigin = sender?.origin ?? "";
        state.details = new ResponseDetailsRecorder(responseDetailsVersion, {
          // A hold timer that outlives this recording (Stop, or a new recording on the tab) delivers nothing.
          deliver: (entry, groupId) => {
            if (activeRecordings.get(tabId) === state) deliverEntry(tabId, entry, groupId);
          },
          setTimer: (run, ms) => setTimeout(run, ms),
          clearTimer: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
        });
      }

      activeRecordings.set(tabId, state);
      recordingEntries.set(tabId, []);
      tabService.setData(tabId, TAB_SERVICE_DATA.NETWORK_RECORDING, { active: true });

      // Advanced settings: start-time cache / service-worker wipe for the recorded origin (Chrome/
      // Edge only; feature-guarded no-op elsewhere). Fire-and-forget — NOT awaited — so the
      // synchronous gesture path to openPanel() below is preserved.
      wipeOriginBrowsingData(url, config);

      // Max-duration auto-stop. The keepalive ping keeps the SW alive so this timer fires; the
      // inline isOverMaxDuration check in onCompleted is the fast path on a busy page. (See the
      // sleep/wake caveat in the keepalive comment — the only case this timer can be late.)
      if (config.maxDuration !== undefined) {
        state.maxDurationTimer = setTimeout(() => stopNetworkRecording(tabId, "max-duration"), config.maxDuration);
      }

      addWebRequestListeners();
      if (state.details) addResponseDetailsListeners((id) => activeRecordings.get(id)?.details);
      startKeepalive();
      // Open the panel synchronously in this callback — the LTS sendMessage gesture survives the
      // single tabs.create hop (no await before here), so sidePanel.open() succeeds. The tab is on
      // about:blank, so nothing is loading yet.
      openPanel(tabId);

      resolve(buildStartReply({ targetTabId: tabId, openedMode: openMode, groupsEnabled, responseDetailsVersion }));

      // Now register the body-recorder scripts, THEN navigate the blank tab to the real URL. The
      // await is AFTER openPanel/resolve, so it costs neither the gesture nor the LTS response.
      // Skipped when recordAjax === false (just navigate).
      // active:true re-asserts the tab as focused as it navigates — nudges Chrome to put focus on
      // the page rather than leaving it in the omnibox (the blank tab held no focus). Best-effort.
      const navigate = () => chrome.tabs.update(tabId, { url, active: true }).catch(() => {});
      if (config.recordAjax !== false) {
        registerBodyRecorderScripts().then(navigate, navigate);
      } else {
        navigate();
      }
    });
  });
};

export interface RecordingSummary {
  targetTabId: number;
  url: string;
  startTime: number;
  endTime: number;
  duration: number;
  totalCount: number;
  // Grouped recordings only: the same object last sent on the port (same revision).
  manifest?: GroupsManifest;
}

const buildSummary = (
  recording: NetworkRecordingState,
  totalCount: number,
  manifest?: GroupsManifest
): RecordingSummary => {
  const endTime = Date.now();
  return {
    targetTabId: recording.targetTabId,
    url: recording.url,
    startTime: recording.startTime,
    endTime,
    duration: endTime - recording.startTime,
    totalCount,
    ...(manifest ? { manifest } : {}),
  };
};

const returnFocusToSender = (recording: NetworkRecordingState) =>
  focusSender({
    senderTabId: recording.senderTabId,
    senderWindowId: recording.senderWindowId,
    fallbackUrl: recording.config.fallbackUrl || DEFAULT_FALLBACK_URL,
  });

// Close the recording surface on a user or time-limit stop with config.closeOnStop, THEN return focus
// to the LTS context. ORDER MATTERS: removing a window makes Chrome shuffle OS focus to some other window (with
// multiple profiles open it can even land on a DIFFERENT profile's window), so we refocus LTS AFTER
// the removal resolves — our focus() must be the last word. Window/incognito modes close the WHOLE
// created window (including any tabs the user opened or the recorded flow spawned — LTAR-226) as long
// as our recording tab is still in it and no sibling recording shares it; otherwise just our tab.
// Issued AFTER activeRecordings.delete in stopNetworkRecording so chrome.tabs.onRemoved ->
// cleanupRecording short-circuits (no double "complete").
const closeRecordingSurface = (recording: NetworkRecordingState) => {
  const { openMode, createdWindowId, targetTabId } = recording;
  const refocusLts = () => returnFocusToSender(recording);
  const removeTabThenRefocus = () => chrome.tabs.remove(targetTabId).then(refocusLts, refocusLts);

  if ((openMode === OpenMode.WINDOW || openMode === OpenMode.INCOGNITO) && createdWindowId !== undefined) {
    chrome.windows.get(createdWindowId, { populate: true }, (win) => {
      if (chrome.runtime.lastError || !win) {
        removeTabThenRefocus();
        return;
      }
      // LTAR-226: the dedicated recording window closes WHOLESALE on stop, even when extra tabs were
      // opened in it (manually or by the recorded flow). The old guard removed the window only when
      // it held <= 1 tab, so a second tab left it open — the reported bug. Guard on OWNERSHIP, not
      // tab count: close the whole window only while our recording tab is still inside it.
      const tabs = win.tabs ?? [];
      const ourTabStillHere = tabs.some((t) => t.id === targetTabId);
      // Our own recording is already out of activeRecordings by now (see the ordering note above), so
      // any remaining tab that IS an active recording is a SIBLING the user dragged in — removing the
      // window would kill it. Fall back to closing only our tab in that case.
      const holdsSiblingRecording = tabs.some(
        (t) => t.id !== targetTabId && t.id !== undefined && activeRecordings.has(t.id)
      );

      if (ourTabStillHere && !holdsSiblingRecording) {
        chrome.windows.remove(createdWindowId).then(refocusLts, refocusLts);
      } else {
        // Our tab was dragged out into another window, or a sibling recording shares this one — don't
        // nuke a window that isn't solely ours; close just our tab wherever it now lives.
        removeTabThenRefocus();
      }
    });
    return;
  }
  removeTabThenRefocus();
};

export const stopNetworkRecording = (
  targetTabId: number,
  reason: StopReason = "user"
): { success: boolean; error?: string } => {
  const recording = activeRecordings.get(targetTabId);
  if (!recording) {
    return { success: false, error: `No active recording for tab ${targetTabId}` };
  }

  // Held entries go out first, so they precede the manifest and `complete` and are counted.
  recording.details?.flush();
  const entries = recordingEntries.get(targetTabId) || [];

  if (recording.maxDurationTimer !== undefined) clearTimeout(recording.maxDurationTimer);
  cancelDisconnectGrace(targetTabId);

  // Stop returns { success } only. Whoever holds the stream (LTS) learns of the end via the
  // port `complete` signal and fetches the metadata with getNetworkRecordingSummary — the same
  // path regardless of who triggered this stop (LTS or the side panel) — so retain it briefly.
  // A grouped recording builds its final manifest first so the summary carries the same one.
  const manifest = recording.session?.finish({ timeLimitReached: reason === "max-duration" });
  retainSummary(buildSummary(recording, entries.length, manifest), recording.detailsOrigin);

  // Signal subscribed LTS ports before tearing down the buffer.
  streamCompleteToPorts(targetTabId, manifest);
  // Tell the side panel why it ended so it can show the right stopped state / banner.
  notifyPanelEnded(targetTabId, reason);
  // v2: tell the page script to stop capturing bodies (gates its callback off; no clearInterceptors).
  sendBodyCaptureSignal(targetTabId, EXTENSION_MESSAGES.STOP_NETWORK_BODY_CAPTURE);

  activeRecordings.delete(targetTabId);
  recordingEntries.delete(targetTabId);
  clearFirstSeenStarts(targetTabId);
  tabService.removeData(targetTabId, TAB_SERVICE_DATA.NETWORK_RECORDING);

  if (activeRecordings.size === 0) {
    removeWebRequestListeners();
    // v2: no recordings left — stop injecting the body-recorder content scripts into every browsed tab.
    unregisterBodyRecorderScripts();
  }
  if (recording.details) onResponseDetailsRecordingEnded();
  stopKeepaliveIfIdle();

  // A time-limit stop ends like the user's own Stop. Failures leave the surface and its banner in
  // place, since pulling focus over the banner that explains them would be surprising.
  const surfaceAction = surfaceActionOnStop(reason, !!recording.config.closeOnStop);
  if (surfaceAction === "close") {
    // closeRecordingSurface removes the surface and THEN refocuses LTS (focus must be the last
    // action so it wins Chrome's post-close focus shuffle — see the ordering note there).
    closeRecordingSurface(recording);
  } else if (surfaceAction === "refocus") {
    returnFocusToSender(recording);
  }

  return { success: true };
};

// Summaries are retained for a short window after a recording ends so a stream consumer can
// fetch them on `complete` even though the buffer/state are already torn down.
const recentSummaries = new Map<number, RecordingSummary>();
const retainedDetailsOrigins = new WeakMap<RecordingSummary, string>();
const SUMMARY_RETENTION_MS = 5 * 60 * 1000;

const retainSummary = (summary: RecordingSummary, detailsOrigin?: string) => {
  recentSummaries.set(summary.targetTabId, summary);
  if (detailsOrigin !== undefined) retainedDetailsOrigins.set(summary, detailsOrigin);
  setTimeout(() => {
    const current = recentSummaries.get(summary.targetTabId);
    if (current === summary) recentSummaries.delete(summary.targetTabId);
  }, SUMMARY_RETENTION_MS);
};

/**
 * Fetch the final summary for a recording. Call this AFTER the stream's `complete` signal —
 * it only succeeds once the recording has stopped (the summary is retained ~5 min after end).
 * While the recording is still active it returns an error, so a half-finished summary is never
 * mistaken for the final one. Works regardless of who triggered the stop (LTS or the side panel).
 */
export const getNetworkRecordingSummary = (
  targetTabId: number
): { success: boolean; summary?: RecordingSummary; error?: string } => {
  if (activeRecordings.has(targetTabId)) {
    return { success: false, error: `Recording for tab ${targetTabId} is still active` };
  }
  const retained = recentSummaries.get(targetTabId);
  if (retained) {
    return { success: true, summary: retained };
  }
  return { success: false, error: `No summary for tab ${targetTabId}` };
};

export interface NetworkRecordingPanelState {
  active: boolean;
  entries: NetworkHarEntry[];
  startTime: number;
  url: string;
  // Grouped recordings only. `view` places every entry (view.groups[].requestIds); entries that are
  // in no group were deleted. After Stop, `manifest` stands in for the live view.
  groupsEnabled?: true;
  responseDetails?: number;
  view?: PanelGroupsView;
  endTime?: number;
  manifest?: GroupsManifest;
}

export const getNetworkRecordingState = (tabId: number): NetworkRecordingPanelState | null => {
  const recording = activeRecordings.get(tabId);
  if (!recording) {
    // A grouped panel reopened after Stop reads the retained manifest instead of showing "Recording".
    const ended = recentSummaries.get(tabId);
    if (!ended?.manifest) return null;
    return {
      active: false,
      entries: [],
      startTime: ended.startTime,
      endTime: ended.endTime,
      url: ended.url,
      groupsEnabled: true,
      manifest: ended.manifest,
    };
  }

  const buffered = recordingEntries.get(tabId) || [];
  const held = recording.details;
  return {
    active: true,
    entries: held ? buffered.filter((entry) => !held.isHeld(entry)) : buffered,
    startTime: recording.startTime,
    url: recording.url,
    ...(recording.session ? { groupsEnabled: true as const, view: recording.session.view() } : {}),
    ...(recording.details ? { responseDetails: recording.details.version } : {}),
  };
};

// --- Side panel commands (grouped recordings only) -------------------------------------------
// The service worker owns every group; the panel sends a command and redraws from the snapshot it
// gets back. See GroupedRecordingSession for what each command sends to the panel and the port.

type NotGrouped = { ok: false; reason: "not-recording" | "not-grouped" };

const withSession = <T>(tabId: number | undefined, run: (session: GroupedRecordingSession) => T): T | NotGrouped => {
  const recording = tabId === undefined ? undefined : activeRecordings.get(tabId);
  if (!recording) return { ok: false, reason: "not-recording" };
  if (!recording.session) return { ok: false, reason: "not-grouped" };
  return run(recording.session);
};

export const pauseNetworkRecording = (tabId?: number): SimpleResult => withSession(tabId, (s) => s.pause());

export const resumeNetworkRecording = (tabId?: number): SimpleResult => withSession(tabId, (s) => s.resume());

export const createNetworkRecordingGroup = (tabId?: number): NewGroupResult => withSession(tabId, (s) => s.newGroup());

export const renameNetworkRecordingGroup = (
  tabId: number | undefined,
  groupId: string,
  name: string
): RenameGroupResult => withSession(tabId, (s) => s.rename(groupId, name));

export const moveNetworkRecordingRequests = (
  tabId: number | undefined,
  requestIds: string[],
  targetGroupId: string
): OperationResult => withSession(tabId, (s) => s.move(requestIds, targetGroupId));

export const deleteNetworkRecordingRequests = (tabId: number | undefined, requestIds: string[]): OperationResult =>
  withSession(tabId, (s) => s.delete(requestIds));

export const undoNetworkRecordingOperation = (tabId: number | undefined, opId: string): SimpleResult =>
  withSession(tabId, (s) => s.undo(opId));

export const handleNetworkRecordingOnClientPageLoad = (tab: chrome.tabs.Tab) => {
  const recordingData = tabService.getData(tab.id, TAB_SERVICE_DATA.NETWORK_RECORDING);
  if (!recordingData?.active) return;
  openPanel(tab.id);
};

const anyResponseDetailsRecording = (): boolean =>
  Array.from(activeRecordings.values()).some((recording) => !!recording.details);

/** After a response-details recording is removed from activeRecordings. */
const onResponseDetailsRecordingEnded = () => {
  if (!anyResponseDetailsRecording()) removeResponseDetailsListeners();
  if (activeRecordings.size > 0) updateBodyRecorderFiles().catch(() => {});
};

const cleanupRecording = (tabId: number) => {
  cancelDisconnectGrace(tabId);
  const recording = activeRecordings.get(tabId);
  let manifest: GroupsManifest | undefined;
  recording?.details?.flush();
  if (recording) {
    if (recording.maxDurationTimer !== undefined) clearTimeout(recording.maxDurationTimer);
    manifest = recording.session?.finish();
    retainSummary(buildSummary(recording, recordingEntries.get(tabId)?.length ?? 0, manifest), recording.detailsOrigin);
  }
  streamCompleteToPorts(tabId, manifest);
  // The recorded tab closed — its panel is gone with it, but send for contract completeness.
  notifyPanelEnded(tabId, "tab-closed");
  activeRecordings.delete(tabId);
  recordingEntries.delete(tabId);
  clearFirstSeenStarts(tabId);
  if (activeRecordings.size === 0) {
    removeWebRequestListeners();
    unregisterBodyRecorderScripts(); // no recordings left — stop injecting the body-recorder scripts
  }
  if (recording?.details) onResponseDetailsRecordingEnded();
  stopKeepaliveIfIdle();
};

chrome.tabs.onRemoved.addListener((tabId) => {
  if (!activeRecordings.has(tabId)) return;
  cleanupRecording(tabId);
});

// Chromium 1393762: after the extension is toggled off->on, dynamically-registered content scripts
// silently stop injecting into incognito windows until a full reload (getRegisteredContentScripts
// still lists them). Re-assert the body-recorder registration (idempotent) whenever a new window
// opens while an ajax-recording is active, so a mid-session incognito window still captures bodies.
chrome.windows.onCreated.addListener(() => {
  const anyAjaxRecording = Array.from(activeRecordings.values()).some((r) => r.config.recordAjax !== false);
  if (anyAjaxRecording) registerBodyRecorderScripts();
});
