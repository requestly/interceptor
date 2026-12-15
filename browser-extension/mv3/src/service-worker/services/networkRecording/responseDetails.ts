import {
  BodyInfo,
  HarCookie,
  HarHeader,
  RecordedDetails,
  RecordedDetailsV1,
  RedirectHop,
  RESPONSE_DETAILS_VERSION,
  utf8ByteLength,
} from "common/networkRecordingProtocol";
import { attachDetails, NetworkHarEntry } from "./harBuilder";

// Response details for recordings that opted in with `config.responseDetails`. Free of chrome.*:
// the recorder's webRequest handlers in index.ts feed the side-record events and every built entry
// through hold*(), and deliver what comes out, in receipt order.

export const PAIRING_HOLD_MS = 1500;
export const PAIRING_WINDOW_MS = 2000;
export const SIDE_RECORD_TTL_MS = 60_000;
export const IN_FLIGHT_TTL_MS = 10 * 60_000;
export const HEADER_VALUE_CAP = 8 * 1024;
export const DETAILS_CAP = 256 * 1024;
export const MAX_HOPS = 20;
export const REQUEST_BODY_TEXT_CAP = 2 * 1024 * 1024;
export const ENTRY_POST_CAP = 24 * 1024 * 1024;
export const RECORDING_BUDGET = 32 * 1024 * 1024;

const REQUEST_TOO_LARGE = 101;
const RESPONSE_TOO_LARGE = 102;

export const OMITTED: RecordedDetails = { v: RESPONSE_DETAILS_VERSION, omitted: "budget" };

// --- Headers and cookies ---------------------------------------------------------------------------

export interface ObservedHeader {
  name: string;
  value?: string;
}

export const toHeaders = (headers: ObservedHeader[] | undefined): HarHeader[] =>
  (headers || []).map((h) => ({ name: h.name, value: h.value ?? "" }));

const copyHeaders = (headers: HarHeader[] | undefined): HarHeader[] =>
  (headers || []).map((h) => ({ name: h.name, value: h.value }));

const headerValues = (headers: HarHeader[], name: string): string[] =>
  headers.filter((h) => h.name.toLowerCase() === name).map((h) => h.value);

/** Observed list first; a header only the page set is appended, never dropped. */
export const mergeHeaders = (pageHeaders: HarHeader[], observed: HarHeader[]): HarHeader[] => {
  const seen = new Set(observed.map((h) => h.name.toLowerCase()));
  return [...copyHeaders(observed), ...copyHeaders(pageHeaders).filter((h) => !seen.has(h.name.toLowerCase()))];
};

export const parseCookieHeader = (value: string | undefined): HarCookie[] => {
  if (!value) return [];
  return value
    .split(";")
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const eq = part.indexOf("=");
      return eq === -1
        ? { name: part, value: "" }
        : { name: part.slice(0, eq).trim(), value: part.slice(eq + 1).trim() };
    });
};

const SAME_SITE: Record<string, HarCookie["sameSite"]> = { strict: "Strict", lax: "Lax", none: "None" };

// The ECMAScript Date range; a larger Max-Age is clamped to it, as RFC 6265 does to the latest representable date.
const MAX_DATE_MS = 8.64e15;

export const parseSetCookie = (value: string, now: number = Date.now()): HarCookie | null => {
  const [pair, ...attributes] = value.split(";");
  if (!pair || !pair.trim()) return null;
  const eq = pair.indexOf("=");
  const cookie: HarCookie =
    eq === -1 ? { name: "", value: pair.trim() } : { name: pair.slice(0, eq).trim(), value: pair.slice(eq + 1).trim() };
  let maxAge: number | undefined;
  attributes.forEach((attribute) => {
    const at = attribute.indexOf("=");
    const key = (at === -1 ? attribute : attribute.slice(0, at)).trim().toLowerCase();
    const raw = at === -1 ? "" : attribute.slice(at + 1).trim();
    if (key === "path") cookie.path = raw;
    else if (key === "domain") cookie.domain = raw;
    else if (key === "expires") {
      const time = Date.parse(raw);
      if (!Number.isNaN(time)) cookie.expires = new Date(time).toISOString();
    } else if (key === "max-age") {
      const seconds = Number(raw);
      if (raw && Number.isFinite(seconds)) maxAge = seconds;
    } else if (key === "httponly") cookie.httpOnly = true;
    else if (key === "secure") cookie.secure = true;
    else if (key === "samesite" && SAME_SITE[raw.toLowerCase()]) cookie.sameSite = SAME_SITE[raw.toLowerCase()];
  });
  if (maxAge !== undefined) {
    cookie.expires = new Date(Math.min(MAX_DATE_MS, Math.max(-MAX_DATE_MS, now + maxAge * 1000))).toISOString();
  }
  return cookie;
};

export const requestCookies = (headers: HarHeader[]): HarCookie[] =>
  headerValues(headers, "cookie").flatMap(parseCookieHeader);

export const responseCookies = (headers: HarHeader[], now: number = Date.now()): HarCookie[] =>
  headerValues(headers, "set-cookie")
    .flatMap((value) => value.split("\n"))
    .map((value) => parseSetCookie(value, now))
    .filter((cookie): cookie is HarCookie => cookie !== null);

// --- Bodies ----------------------------------------------------------------------------------------

const baseMime = (mime: string | undefined): string => (mime || "").split(";")[0].trim().toLowerCase();

export const isTextLikeMime = (mime: string | undefined): boolean => {
  const m = baseMime(mime);
  return (
    m === "" ||
    m.startsWith("text/") ||
    m === "application/json" ||
    m.endsWith("+json") ||
    m === "application/xml" ||
    m.endsWith("+xml") ||
    m === "application/javascript" ||
    m === "application/x-www-form-urlencoded" ||
    m === "application/graphql"
  );
};

const isMediaMime = (mime: string | undefined): boolean => /^(image|audio|video)\//.test(baseMime(mime));

const isBodylessMethod = (method: string): boolean => {
  const m = method.toUpperCase();
  return m === "GET" || m === "HEAD";
};

const emptyBody = (mimeType = ""): BodyInfo => ({ state: "empty", mimeType, size: 0 });

const contentType = (headers: HarHeader[]): string => headerValues(headers, "content-type")[0] || "";

const BINARY_CONTROL = /[\u0000-\u0008\u000B\u000E-\u001F\u007F]/;

/** A non-POST request body copied by the details page script, capped there at 2 MB. */
export interface CapturedRequestBody {
  text?: string;
  size: number;
  truncated?: boolean;
  binary?: boolean;
  contentType?: string;
}

/** R3, R4: the body of the request a page capture's `entry.request` describes. */
export const pageRequestBody = (entry: NetworkHarEntry, captured: CapturedRequestBody | undefined): BodyInfo => {
  const { method } = entry.request;
  // The SDK gives the type the browser sends when the page sets none (FormData's multipart boundary).
  const mimeType =
    entry.request.postData?.mimeType || contentType(entry.request.headers) || captured?.contentType || "";
  if (isBodylessMethod(method)) return emptyBody(mimeType);
  if (method.toUpperCase() === "POST") {
    if ((entry._truncated || []).includes(REQUEST_TOO_LARGE)) return { state: "too-large", mimeType, size: -1 };
    const text = entry.request.postData?.text;
    return text ? { state: "captured", mimeType, size: utf8ByteLength(text) } : emptyBody(mimeType);
  }
  if (!captured || typeof captured.size !== "number") return { state: "not-captured", mimeType, size: -1 };
  if (captured.binary) {
    return captured.size === 0 ? emptyBody(mimeType) : { state: "binary", mimeType, size: captured.size };
  }
  if (captured.truncated || captured.size > REQUEST_BODY_TEXT_CAP || typeof captured.text !== "string") {
    return captured.size === 0 && !captured.truncated
      ? emptyBody(mimeType)
      : { state: "too-large", mimeType, size: captured.size };
  }
  if (captured.text === "") return emptyBody(mimeType);
  if (BINARY_CONTROL.test(captured.text)) return { state: "binary", mimeType, size: captured.size };
  return { state: "captured", mimeType, size: utf8ByteLength(captured.text), text: captured.text };
};

/** `chrome.webRequest` request body, as `onBeforeRequest` reports it with `requestBody`. */
export interface WebRequestBody {
  error?: string;
  formData?: { [key: string]: string[] };
  raw?: { bytes?: ArrayBuffer; file?: string }[];
}

/** A webRequest entry's request body, encoded when the request starts. `mimeType` is set only for form data. */
export type WebRequestBodyCopy = Omit<BodyInfo, "mimeType"> & { mimeType?: string };

const FORM_MIME = "application/x-www-form-urlencoded";

const textCopy = (text: string): WebRequestBodyCopy => {
  if (text === "") return { state: "empty", size: 0 };
  const size = utf8ByteLength(text);
  if (size > REQUEST_BODY_TEXT_CAP) return { state: "too-large", size };
  return { state: "captured", size, text };
};

/**
 * Form data as an urlencoded string, each key's values in order (Chrome groups values by key and
 * reports the keys sorted, so field order across keys is not the page's); raw parts joined and read as UTF-8.
 */
export const encodeWebRequestBody = (body: WebRequestBody | null | undefined): WebRequestBodyCopy => {
  const notCaptured: WebRequestBodyCopy = { state: "not-captured", size: -1 };
  if (!body || body.error) return notCaptured;
  if (body.formData) {
    const params = new URLSearchParams();
    Object.keys(body.formData).forEach((name) =>
      (body.formData![name] || []).forEach((value) => params.append(name, value))
    );
    return { ...textCopy(params.toString()), mimeType: FORM_MIME };
  }
  const parts = body.raw || [];
  if (parts.length === 0 || parts.some((part) => !part.bytes)) return notCaptured;
  const total = parts.reduce((sum, part) => sum + part.bytes!.byteLength, 0);
  if (total === 0) return { state: "empty", size: 0 };
  if (total > REQUEST_BODY_TEXT_CAP) return { state: "too-large", size: total };
  const bytes = new Uint8Array(total);
  let offset = 0;
  parts.forEach((part) => {
    bytes.set(new Uint8Array(part.bytes!), offset);
    offset += part.bytes!.byteLength;
  });
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return { state: "binary", size: total };
  }
  if (BINARY_CONTROL.test(text)) return { state: "binary", size: total };
  return textCopy(text);
};

/** R9, R10. */
export const responseBodyInfo = (
  entry: NetworkHarEntry,
  source: "webRequest" | "page",
  finalMethod: string
): BodyInfo => {
  const { status, content } = entry.response;
  const mimeType = content.mimeType || "";
  if (entry._error || status === 0) return { state: "not-captured", mimeType, size: -1 };
  if ((entry._truncated || []).includes(RESPONSE_TOO_LARGE)) return { state: "too-large", mimeType, size: -1 };
  if ((status >= 100 && status < 200) || status === 204 || status === 304) return emptyBody(mimeType);
  if (finalMethod.toUpperCase() === "HEAD") return emptyBody(mimeType);
  if (source === "webRequest") return { state: "not-captured", mimeType, size: content.size ?? -1 };
  const text = content.text;
  if (text === undefined || text === "") {
    return isMediaMime(mimeType) ? { state: "not-captured", mimeType, size: -1 } : emptyBody(mimeType);
  }
  const size = utf8ByteLength(text);
  if (isTextLikeMime(mimeType)) return { state: "captured", mimeType, size };
  return { state: isMediaMime(mimeType) ? "media" : "binary", mimeType, size };
};

const copyBody = (body: BodyInfo): BodyInfo => ({ ...body });

const METHOD_KEEPING_REDIRECTS = [301, 302, 307, 308];

/**
 * The body a redirect target carries: none after a change to GET/HEAD, otherwise the same one, as
 * Fetch resends it after 307/308 and after a 301/302 that kept the method.
 */
const bodyAfterRedirect = (previousStatus: number, method: string, previousBody: BodyInfo): BodyInfo => {
  if (isBodylessMethod(method)) return emptyBody();
  if (METHOD_KEEPING_REDIRECTS.includes(previousStatus)) return copyBody(previousBody);
  return { state: "not-captured", mimeType: "", size: -1 };
};

// --- URLs ------------------------------------------------------------------------------------------

export const normalizeUrl = (url: string, base?: string): string => {
  try {
    const parsed = base ? new URL(url, base) : new URL(url);
    parsed.hash = "";
    return parsed.href;
  } catch {
    return String(url).split("#")[0];
  }
};

export const pairKey = (method: string, url: string, base?: string): string =>
  `${String(method).toUpperCase()} ${normalizeUrl(url, base)}`;

const resolveLocation = (location: string, url: string): string => {
  try {
    return new URL(location, url).href;
  } catch {
    return location;
  }
};

const parseStatusText = (statusLine: string | undefined): string => {
  const match = (statusLine || "").match(/^\S+\s+\d+\s*(.*)$/);
  return match ? (match[1] || "").trim() : "";
};

// --- Side records ----------------------------------------------------------------------------------

export interface SideRequestEvent {
  requestId: string;
  tabId: number;
  frameId: number;
  method: string;
  url: string;
  type: string;
  timeStamp: number;
  requestBody?: WebRequestBody | null;
}

export interface SideResponseEvent extends SideRequestEvent {
  statusCode: number;
  statusLine?: string;
  responseHeaders?: ObservedHeader[];
  ip?: string;
}

export interface SideRedirectEvent extends SideResponseEvent {
  redirectUrl: string;
}

export interface SideErrorEvent extends SideRequestEvent {
  error: string;
}

interface SideRequest {
  method: string;
  url: string;
  /** The array the recorder's correlation entry holds, shared rather than copied. */
  headers?: ObservedHeader[];
  timeStamp: number;
}

interface SideHop {
  request: SideRequest;
  status: number;
  statusText: string;
  location: string;
  headers: HarHeader[];
  ip?: string;
}

export interface SideRecord {
  requestId: string;
  tabId: number;
  frameId: number;
  type: string;
  key: string;
  startedAt: number;
  seq: number;
  hops: SideHop[];
  current: SideRequest;
  /** The first request's body; webRequest entries only, so a page capture's own body always wins. */
  requestBody?: WebRequestBodyCopy;
  responseHeaders?: HarHeader[];
  done: boolean;
  completedAt?: number;
  error?: string;
  claimed: boolean;
}

/** HSTS upgrades and redirects made by extensions are not server hops (R6). */
const isInternalRedirect = (event: SideRedirectEvent): boolean =>
  /internal redirect/i.test(event.statusLine || "") ||
  (event.responseHeaders || []).some((h) => h.name.toLowerCase() === "non-authoritative-reason");

// --- Details -----------------------------------------------------------------------------------------

const hopsToWire = (hops: SideHop[], firstBody: BodyInfo, pageHeaders?: HarHeader[]): RedirectHop[] => {
  const wire: RedirectHop[] = [];
  hops.forEach((hop, index) => {
    const observed = toHeaders(hop.request.headers);
    const headers = index === 0 && pageHeaders ? mergeHeaders(pageHeaders, observed) : copyHeaders(observed);
    const body =
      index === 0
        ? copyBody(firstBody)
        : bodyAfterRedirect(wire[index - 1].response.status, hop.request.method, wire[index - 1].request.body);
    wire.push({
      request: {
        method: hop.request.method,
        url: hop.request.url,
        headers,
        cookies: requestCookies(headers),
        body,
      },
      response: {
        status: hop.status,
        statusText: hop.statusText,
        location: hop.location,
        headers: copyHeaders(hop.headers),
        cookies: responseCookies(hop.headers),
      },
      startedDateTime: new Date(hop.request.timeStamp).toISOString(),
      ...(hop.ip ? { serverIPAddress: hop.ip } : {}),
    });
  });
  return wire;
};

const finalBody = (redirects: RedirectHop[], method: string, firstBody: BodyInfo): BodyInfo => {
  if (redirects.length === 0) return isBodylessMethod(method) ? emptyBody(firstBody.mimeType) : copyBody(firstBody);
  const last = redirects[redirects.length - 1];
  return bodyAfterRedirect(last.response.status, method, last.request.body);
};

const webRequestFirstBody = (record: SideRecord | undefined): BodyInfo => {
  const copy = record?.requestBody;
  if (!copy) return { state: "not-captured", mimeType: "", size: -1 };
  const headers = toHeaders(record!.hops.length ? record!.hops[0].request.headers : record!.current.headers);
  const headerMime = contentType(headers);
  // Chrome also reports multipart bodies as formData, with file fields reduced to their names, so
  // without an urlencoded Content-Type the rebuilt text cannot be trusted.
  if (copy.mimeType === FORM_MIME && (!headerMime || baseMime(headerMime) !== FORM_MIME)) {
    return { state: "not-captured", mimeType: headerMime || "", size: -1 };
  }
  return { ...copy, mimeType: copy.mimeType ?? headerMime };
};

/** webRequest entries: document, script, CSS, image, font, media, other (R5, R10). */
export const buildWebRequestDetails = (entry: NetworkHarEntry, record?: SideRecord): RecordedDetailsV1 => {
  const { method, url } = entry.request;
  const usable = record && record.done ? record : undefined;
  const firstMethod = usable?.hops[0]?.request.method ?? method;
  const firstBody: BodyInfo = isBodylessMethod(firstMethod) ? emptyBody() : webRequestFirstBody(usable);
  const redirects = usable ? hopsToWire(usable.hops, firstBody) : [];
  const requestHeaders = usable?.current.headers
    ? toHeaders(usable.current.headers)
    : copyHeaders(entry.request.headers);
  const failed = !!entry._error || entry.response.status === 0;
  const responseHeaders = failed
    ? []
    : usable?.responseHeaders
    ? copyHeaders(usable.responseHeaders)
    : copyHeaders(entry.response.headers);
  return {
    v: RESPONSE_DETAILS_VERSION,
    source: "webRequest",
    request: {
      method,
      url,
      headers: requestHeaders,
      cookies: requestCookies(requestHeaders),
      body: finalBody(redirects, method, firstBody),
    },
    response: {
      headers: responseHeaders,
      cookies: responseCookies(responseHeaders),
      body: responseBodyInfo(entry, "webRequest", method),
    },
    redirects,
  };
};

export interface PageCapture {
  api?: string;
  key: string;
  startedAt: number;
  requestBody?: CapturedRequestBody;
}

const pageApi = (api: string | undefined): "xhr" | "fetch" | undefined => {
  if (api === "fetch") return "fetch";
  if (api === "xmlhttprequest" || api === "xhr") return "xhr";
  return undefined;
};

/** XHR and fetch captured by the page script (R3-R8). */
export const buildPageDetails = (
  entry: NetworkHarEntry,
  capture: PageCapture,
  record?: SideRecord
): RecordedDetailsV1 => {
  const api = pageApi(capture.api);
  const firstBody = pageRequestBody(entry, capture.requestBody);
  const pageHeaders = entry.request.headers;

  if (!record || !record.done) {
    const { method, url } = entry.request;
    return {
      v: RESPONSE_DETAILS_VERSION,
      source: "page",
      ...(api ? { api } : {}),
      paired: false,
      request: {
        method,
        url,
        headers: copyHeaders(pageHeaders),
        cookies: [],
        body: isBodylessMethod(method) ? emptyBody(firstBody.mimeType) : copyBody(firstBody),
      },
      response: {
        headers: copyHeaders(entry.response.headers),
        cookies: [],
        body: responseBodyInfo(entry, "page", method),
      },
      redirects: [],
    };
  }

  const redirects = hopsToWire(record.hops, firstBody, pageHeaders);
  const { method, url } = record.current;
  const observed = toHeaders(record.current.headers);
  const requestHeaders = redirects.length ? copyHeaders(observed) : mergeHeaders(pageHeaders, observed);
  const responseHeaders = record.error ? [] : copyHeaders(record.responseHeaders);
  return {
    v: RESPONSE_DETAILS_VERSION,
    source: "page",
    ...(api ? { api } : {}),
    paired: true,
    request: {
      method,
      url,
      headers: requestHeaders,
      cookies: requestCookies(requestHeaders),
      body: finalBody(redirects, method, firstBody),
    },
    response: {
      headers: responseHeaders,
      cookies: responseCookies(responseHeaders),
      body: responseBodyInfo(entry, "page", method),
    },
    redirects,
  };
};

// --- Caps ------------------------------------------------------------------------------------------

const capBodyText = (body: BodyInfo): { body: BodyInfo; cut: boolean } => {
  if (typeof body.text !== "string") return { body, cut: false };
  const size = utf8ByteLength(body.text);
  if (size <= REQUEST_BODY_TEXT_CAP) return { body, cut: false };
  return { body: { state: "too-large", mimeType: body.mimeType, size }, cut: true };
};

const withoutText = (body: BodyInfo): BodyInfo => {
  if (body.text === undefined) return body;
  const { text: _text, ...rest } = body;
  return rest;
};

const sizeWithoutBodyText = (details: RecordedDetailsV1): number =>
  utf8ByteLength(
    JSON.stringify({
      ...details,
      request: { ...details.request, body: withoutText(details.request.body) },
      redirects: details.redirects.map((hop) => ({
        ...hop,
        request: { ...hop.request, body: withoutText(hop.request.body) },
      })),
    })
  );

/** Per-entry caps (contract 5.1): 8 KB header and cookie values, 20 hops, 256 KB without the body text. */
export const capDetails = (details: RecordedDetailsV1): RecordedDetailsV1 => {
  let truncated = !!details.truncated;
  const cutValue = (value: string): string => {
    if (value.length <= HEADER_VALUE_CAP) return value;
    truncated = true;
    return value.slice(0, HEADER_VALUE_CAP);
  };
  const cutHeaders = (headers: HarHeader[]) => headers.map((h) => ({ name: h.name, value: cutValue(h.value) }));
  const cutCookies = (cookies: HarCookie[]) => cookies.map((c) => ({ ...c, value: cutValue(c.value) }));

  const requestBody = capBodyText(details.request.body);
  let redirects = details.redirects;
  if (redirects.length > MAX_HOPS) {
    redirects = redirects.slice(0, MAX_HOPS);
    truncated = true;
  }
  redirects = redirects.map((hop) => {
    const body = capBodyText(hop.request.body);
    if (body.cut) truncated = true;
    return {
      ...hop,
      request: {
        ...hop.request,
        headers: cutHeaders(hop.request.headers),
        cookies: cutCookies(hop.request.cookies),
        body: body.body,
      },
      response: {
        ...hop.response,
        headers: cutHeaders(hop.response.headers),
        cookies: cutCookies(hop.response.cookies),
      },
    };
  });

  const capped: RecordedDetailsV1 = {
    ...details,
    request: {
      ...details.request,
      headers: cutHeaders(details.request.headers),
      cookies: cutCookies(details.request.cookies),
      body: requestBody.body,
    },
    response: {
      ...details.response,
      headers: cutHeaders(details.response.headers),
      cookies: cutCookies(details.response.cookies),
    },
    redirects,
  };
  if (requestBody.cut) truncated = true;
  if (truncated) capped.truncated = true;
  else delete capped.truncated;

  while (capped.redirects.length > 0 && sizeWithoutBodyText(capped) > DETAILS_CAP) {
    capped.redirects = capped.redirects.slice(0, -1);
    capped.truncated = true;
  }
  return capped;
};

/** Over the 256 KB cap even with every hop dropped, so `_details` is omitted. */
export const exceedsDetailsCap = (details: RecordedDetailsV1): boolean => sizeWithoutBodyText(details) > DETAILS_CAP;

// Only entries carrying large bodies are serialized to measure them; below this, even worst-case
// escaping keeps the base entry far under the post cap.
const EXACT_SIZE_THRESHOLD = 3 * 1024 * 1024;

/** True when the entry with `detailsSize` more bytes of `_details` would exceed the safe post size. */
export const exceedsPostCap = (entry: NetworkHarEntry, detailsSize: number): boolean => {
  const bodies = (entry.response.content.text?.length ?? 0) + (entry.request.postData?.text?.length ?? 0);
  if (bodies + detailsSize < EXACT_SIZE_THRESHOLD) return false;
  return utf8ByteLength(JSON.stringify(entry)) + detailsSize + 16 > ENTRY_POST_CAP;
};

// --- Recorder: side records, pairing, in-order hold --------------------------------------------------

export interface RecorderDeps {
  deliver: (entry: NetworkHarEntry, groupId?: string) => void;
  setTimer: (run: () => void, ms: number) => unknown;
  clearTimer: (timer: unknown) => void;
}

interface HeldItem {
  entry: NetworkHarEntry;
  groupId?: string;
  requestId?: string;
  page?: PageCapture;
  record?: SideRecord;
  ready: boolean;
  timer?: unknown;
}

/** One per flagged recording. */
export class ResponseDetailsRecorder {
  private readonly records = new Map<string, SideRecord>();
  private queue: HeldItem[] = [];
  private budgetUsed = 0;
  private seq = 0;
  private closed = false;

  constructor(readonly version: number, private readonly deps: RecorderDeps) {}

  get heldCount(): number {
    return this.queue.length;
  }

  /** Still waiting for its details: delivered live on release, so a subscribe backfill leaves it out. */
  isHeld(entry: NetworkHarEntry): boolean {
    return this.queue.some((item) => item.entry === entry);
  }

  // Side-record events, for this recording's tab only.

  onBeforeRequest(event: SideRequestEvent): void {
    const existing = this.records.get(event.requestId);
    if (existing) {
      existing.current = { method: event.method, url: event.url, timeStamp: event.timeStamp };
      return;
    }
    this.records.set(event.requestId, {
      requestId: event.requestId,
      tabId: event.tabId,
      frameId: event.frameId,
      type: event.type,
      key: pairKey(event.method, event.url),
      startedAt: event.timeStamp,
      seq: ++this.seq,
      hops: [],
      current: { method: event.method, url: event.url, timeStamp: event.timeStamp },
      ...(event.type !== "xmlhttprequest" && !isBodylessMethod(event.method)
        ? { requestBody: encodeWebRequestBody(event.requestBody) }
        : {}),
      done: false,
      claimed: false,
    });
  }

  onBeforeSendHeaders(requestId: string, headers: ObservedHeader[] | undefined): void {
    const record = this.records.get(requestId);
    if (record) record.current.headers = headers;
  }

  onBeforeRedirect(event: SideRedirectEvent): void {
    const record = this.records.get(event.requestId);
    if (!record) return;
    const previous = record.current;
    if (!isInternalRedirect(event)) {
      const headers = toHeaders(event.responseHeaders);
      const location = headerValues(headers, "location")[0];
      record.hops.push({
        request: previous,
        status: event.statusCode,
        statusText: parseStatusText(event.statusLine),
        location: location ? resolveLocation(location, previous.url) : event.redirectUrl,
        headers,
        ...(event.ip ? { ip: event.ip } : {}),
      });
    }
    const method =
      event.statusCode === 303 || ((event.statusCode === 301 || event.statusCode === 302) && previous.method === "POST")
        ? previous.method === "HEAD"
          ? "HEAD"
          : "GET"
        : previous.method;
    record.current = { method, url: event.redirectUrl, timeStamp: event.timeStamp };
  }

  onCompleted(event: SideResponseEvent): void {
    this.complete(event.requestId, event.timeStamp, toHeaders(event.responseHeaders));
  }

  onErrorOccurred(event: SideErrorEvent): void {
    this.complete(event.requestId, event.timeStamp, undefined, event.error);
  }

  /** A finished record waits a minute for its entry; one still in flight is dropped only after ten. */
  sweep(now: number): void {
    this.records.forEach((record, requestId) => {
      const expired = record.done
        ? now - (record.completedAt ?? record.startedAt) > SIDE_RECORD_TTL_MS
        : now - record.startedAt > IN_FLIGHT_TTL_MS;
      if (expired) this.records.delete(requestId);
    });
  }

  // Entries, in receipt order.

  holdWebRequest(entry: NetworkHarEntry, groupId: string | undefined, requestId: string): void {
    const item: HeldItem = { entry, groupId, requestId, ready: false };
    const record = this.records.get(requestId);
    if (record?.done) {
      item.record = record;
      item.ready = true;
    }
    this.enqueue(item);
  }

  holdPage(entry: NetworkHarEntry, groupId: string | undefined, page: PageCapture): void {
    const item: HeldItem = { entry, groupId, page, ready: false };
    this.claim(item);
    if (item.record?.done) item.ready = true;
    this.enqueue(item);
  }

  /** Stop: deliver every held entry now, with whatever details exist. Nothing is delivered after. */
  flush(): void {
    this.queue.forEach((item) => {
      if (item.timer !== undefined) this.deps.clearTimer(item.timer);
      item.timer = undefined;
      item.ready = true;
    });
    this.pump();
    this.closed = true;
    this.records.clear();
  }

  private enqueue(item: HeldItem): void {
    if (this.closed) return;
    this.queue.push(item);
    if (!item.ready) {
      item.timer = this.deps.setTimer(() => {
        item.timer = undefined;
        if (this.closed) return;
        item.ready = true;
        this.pump();
      }, PAIRING_HOLD_MS);
    }
    this.pump();
  }

  private complete(
    requestId: string,
    completedAt: number,
    responseHeaders: HarHeader[] | undefined,
    error?: string
  ): void {
    const record = this.records.get(requestId);
    if (!record) return;
    record.done = true;
    record.completedAt = completedAt;
    record.responseHeaders = responseHeaders;
    if (error) record.error = error;
    let changed = false;
    this.queue.forEach((item) => {
      if (item.ready) return;
      if (item.requestId === requestId) item.record = record;
      else if (item.page && !item.record) this.claim(item);
      if (item.record?.done) {
        if (item.timer !== undefined) this.deps.clearTimer(item.timer);
        item.timer = undefined;
        item.ready = true;
        changed = true;
      }
    });
    if (changed) this.pump();
  }

  /** Nearest unclaimed XHR/fetch side record for the same first request, within ±2 s; FIFO on ties. */
  private claim(item: HeldItem): void {
    const page = item.page!;
    let best: SideRecord | undefined;
    let bestDistance = Infinity;
    this.records.forEach((record) => {
      if (record.claimed || record.frameId !== 0 || record.type !== "xmlhttprequest" || record.key !== page.key) return;
      const distance = Math.abs(record.startedAt - page.startedAt);
      if (distance > PAIRING_WINDOW_MS) return;
      if (distance < bestDistance || (distance === bestDistance && best && record.seq < best.seq)) {
        best = record;
        bestDistance = distance;
      }
    });
    if (best) {
      best.claimed = true;
      item.record = best;
    }
  }

  private pump(): void {
    while (this.queue.length > 0 && this.queue[0].ready) {
      const item = this.queue.shift()!;
      this.release(item);
    }
  }

  private release(item: HeldItem): void {
    const record = item.record?.done ? item.record : undefined;
    if (item.record) this.records.delete(item.record.requestId);
    if (item.requestId) this.records.delete(item.requestId);
    const built = item.page
      ? buildPageDetails(item.entry, item.page, record)
      : buildWebRequestDetails(item.entry, record);
    attachDetails(item.entry, this.account(item.entry, capDetails(built)));
    this.deps.deliver(item.entry, item.groupId);
  }

  private account(entry: NetworkHarEntry, details: RecordedDetailsV1): RecordedDetails {
    if (exceedsDetailsCap(details)) return { ...OMITTED };
    const size = utf8ByteLength(JSON.stringify(details));
    if (this.budgetUsed + size > RECORDING_BUDGET || exceedsPostCap(entry, size)) return { ...OMITTED };
    this.budgetUsed += size;
    return details;
  }
}
