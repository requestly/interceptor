import type {
  BodyInfo,
  HarCookie,
  HarHeader,
  RecordedDetails,
  RecordedDetailsV1,
} from "../../networkRecordingProtocol";

// View model for the request details under a row (response-details recordings). No React and no
// chrome.*, so it is unit-tested with the recorder tests.

export interface DetailsEntry {
  request: {
    method: string;
    url: string;
    headers: HarHeader[];
    postData?: { mimeType?: string; text?: string };
  };
  response: {
    status: number;
    statusText?: string;
    headers: HarHeader[];
    content: { mimeType?: string; text?: string; size?: number };
    redirectURL?: string;
  };
  _resourceType?: unknown;
  _request_id?: unknown;
  _error?: string;
  _truncated?: number[];
  _details?: RecordedDetails;
}

export const NOT_CAPTURED = "Body not captured.";
export const NO_PAYLOAD = "No payload.";
export const NO_BODY = "No body.";
export const NO_RESPONSE_COOKIES = "This response didn't set any cookies.";
export const NO_REQUEST_COOKIES = "This request didn't send any cookies.";
export const bodylessPayload = (method: string): string =>
  `No payload. ${method.toUpperCase()} requests don't send one.`;

const v1Of = (entry: DetailsEntry): RecordedDetailsV1 | undefined => {
  const details = entry._details as RecordedDetailsV1 | undefined;
  return details && details.v === 1 && !("omitted" in details) && details.request ? details : undefined;
};

/** Cookies are shown only when the headers were observed on the wire (R7, R8). */
export const wireComplete = (details: RecordedDetailsV1 | undefined): boolean =>
  !!details && (details.source === "webRequest" || details.paired === true);

// --- Chain rows --------------------------------------------------------------------------------------

export interface ChainRow {
  index: number;
  isEntryRow: boolean;
  method: string;
  url: string;
  status: number;
}

/**
 * The rows an entry draws: its redirect chain oldest first, then the final request. The entry row is
 * the one equal to entry.request: the first for a page capture, the last for a webRequest entry (R5).
 */
export const chainRows = (entry: DetailsEntry): ChainRow[] => {
  const details = v1Of(entry);
  const hops = details?.redirects ?? [];
  if (hops.length === 0) {
    return [
      {
        index: 0,
        isEntryRow: true,
        method: entry.request.method,
        url: entry.request.url,
        status: entry.response.status,
      },
    ];
  }
  const entryIndex = details.source === "page" ? 0 : hops.length;
  const rows: ChainRow[] = hops.map((hop, index) => ({
    index,
    isEntryRow: index === entryIndex,
    method: hop.request.method,
    url: hop.request.url,
    status: hop.response.status,
  }));
  rows.push({
    index: hops.length,
    isEntryRow: entryIndex === hops.length,
    method: details.request.method,
    url: details.request.url,
    status: entry.response.status,
  });
  return rows;
};

export const rowKey = (requestId: string, index: number): string => `${requestId}#${index}`;

// --- Bodies ------------------------------------------------------------------------------------------

export type BodyLanguage = "json" | "html" | "text";

export type BodyView = { kind: "text"; raw: string; mimeType: string } | { kind: "message"; message: string };

const isBodyless = (method: string) => ["GET", "HEAD"].includes(method.toUpperCase());

const NOT_SHOWN_STATES: BodyInfo["state"][] = ["too-large", "binary", "media", "not-captured"];

const baseMime = (mime: string | undefined): string => (mime || "").split(";")[0].trim().toLowerCase();

const isTextLike = (mime: string | undefined): boolean => {
  const m = baseMime(mime);
  return (
    m === "" ||
    m.startsWith("text/") ||
    m.includes("json") ||
    m.includes("xml") ||
    m === "application/javascript" ||
    m === "application/x-www-form-urlencoded" ||
    m === "application/graphql"
  );
};

const requestBodyView = (entry: DetailsEntry, method: string, body: BodyInfo | undefined): BodyView => {
  if (body) {
    if (body.state === "captured") {
      const raw = body.text ?? entry.request.postData?.text;
      return raw ? { kind: "text", raw, mimeType: body.mimeType } : { kind: "message", message: NO_PAYLOAD };
    }
    if (NOT_SHOWN_STATES.includes(body.state)) return { kind: "message", message: NOT_CAPTURED };
    return { kind: "message", message: isBodyless(method) ? bodylessPayload(method) : NO_PAYLOAD };
  }
  if (isBodyless(method)) return { kind: "message", message: bodylessPayload(method) };
  if (method.toUpperCase() !== "POST") return { kind: "message", message: NOT_CAPTURED };
  const raw = entry.request.postData?.text;
  if ((entry._truncated || []).includes(101)) return { kind: "message", message: NOT_CAPTURED };
  return raw
    ? { kind: "text", raw, mimeType: entry.request.postData?.mimeType || "" }
    : { kind: "message", message: NO_PAYLOAD };
};

const responseBodyView = (entry: DetailsEntry, body: BodyInfo | undefined): BodyView => {
  const { text, mimeType = "" } = entry.response.content;
  if (body) {
    if (body.state === "captured" && text) return { kind: "text", raw: text, mimeType };
    if (body.state === "empty") return { kind: "message", message: NO_BODY };
    return { kind: "message", message: NOT_CAPTURED };
  }
  if (entry._error || (entry._truncated || []).includes(102)) return { kind: "message", message: NOT_CAPTURED };
  if (text)
    return isTextLike(mimeType) ? { kind: "text", raw: text, mimeType } : { kind: "message", message: NOT_CAPTURED };
  return { kind: "message", message: entry._resourceType === "xhr" ? NO_BODY : NOT_CAPTURED };
};

// --- Chain item details ------------------------------------------------------------------------------

export interface QueryParam {
  name: string;
  value: string;
}

export const queryParams = (url: string): QueryParam[] => {
  try {
    const params: QueryParam[] = [];
    new URL(url).searchParams.forEach((value, name) => params.push({ name, value }));
    return params;
  } catch {
    return [];
  }
};

/** A target with no index was dropped from a truncated chain, so it cannot be opened. */
export interface RedirectTarget {
  index?: number;
  method?: string;
  url: string;
}

export interface ChainItemDetails {
  index: number;
  status: number;
  statusText: string;
  failed: boolean;
  /** Hops after the last kept one were dropped to fit the size cap. */
  truncated: boolean;
  request: {
    method: string;
    url: string;
    headers: HarHeader[];
    /** null hides the Cookies section. */
    cookies: HarCookie[] | null;
    query: QueryParam[];
    body: BodyView;
  };
  response: {
    headers: HarHeader[];
    cookies: HarCookie[] | null;
    body: BodyView;
    redirectsTo?: RedirectTarget;
  };
}

const resolveLocation = (location: string, base: string): string => {
  try {
    return new URL(location, base).href;
  } catch {
    return location;
  }
};

/** Everything one chain item's details show. Computed only for the open row. */
export const chainItemDetails = (entry: DetailsEntry, index: number): ChainItemDetails => {
  const details = v1Of(entry);
  const hops = details?.redirects ?? [];
  const showCookies = wireComplete(details);
  const rows = chainRows(entry);
  const safeIndex = Math.min(Math.max(index, 0), rows.length - 1);

  if (safeIndex < hops.length) {
    const hop = hops[safeIndex];
    const next = rows[safeIndex + 1];
    const cut = !!details?.truncated && safeIndex === hops.length - 1;
    return {
      index: safeIndex,
      status: hop.response.status,
      statusText: hop.response.statusText,
      failed: false,
      truncated: !!details?.truncated,
      request: {
        method: hop.request.method,
        url: hop.request.url,
        headers: hop.request.headers,
        cookies: showCookies ? hop.request.cookies : null,
        query: queryParams(hop.request.url),
        body: requestBodyView(entry, hop.request.method, hop.request.body),
      },
      response: {
        headers: hop.response.headers,
        cookies: showCookies ? hop.response.cookies : null,
        body: { kind: "message", message: NO_BODY },
        redirectsTo: cut
          ? { url: resolveLocation(hop.response.location, hop.request.url) }
          : { index: next.index, method: next.method, url: next.url },
      },
    };
  }

  const request = details?.request;
  const method = request?.method ?? entry.request.method;
  const url = request?.url ?? entry.request.url;
  return {
    index: safeIndex,
    status: entry.response.status,
    statusText: entry.response.statusText || "",
    failed: !!entry._error,
    truncated: !!details?.truncated,
    request: {
      method,
      url,
      headers: request?.headers ?? entry.request.headers,
      cookies: showCookies && request ? request.cookies : null,
      query: queryParams(url),
      body: requestBodyView(entry, method, request?.body),
    },
    response: {
      headers: details?.response.headers ?? entry.response.headers,
      cookies: showCookies && details ? details.response.cookies : null,
      body: responseBodyView(entry, details?.response.body),
    },
  };
};

// --- Body formatting and search ----------------------------------------------------------------------

export const HIGHLIGHT_LIMIT = 256 * 1024;
export const DISPLAY_LIMIT = 2 * 1024 * 1024;

export const formatBytes = (size: number): string => {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
};

export interface FormattedBody {
  display: string;
  language: BodyLanguage;
  notice?: string;
}

const looksLikeJson = (mime: string, raw: string): boolean => {
  if (baseMime(mime).includes("json")) return true;
  const first = raw.trimStart()[0];
  return first === "{" || first === "[";
};

const isValidJson = (raw: string): boolean => {
  try {
    JSON.parse(raw);
    return true;
  } catch {
    return false;
  }
};

const JSON_WHITESPACE = " \t\n\r";

/**
 * Re-indents valid JSON as JSON.stringify(value, null, 2) lays it out, copying every token as
 * written, so numbers past 2^53 and string escapes read as recorded. Undefined past `limit`.
 */
const prettyJson = (raw: string, limit: number): string | undefined => {
  const out: string[] = [];
  let length = 0;
  let depth = 0;
  const push = (text: string): boolean => {
    out.push(text);
    length += text.length;
    return length <= limit;
  };
  const newline = () => push(`\n${"  ".repeat(depth)}`);
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    let ok = true;
    if (JSON_WHITESPACE.includes(ch)) continue;
    if (ch === '"') {
      let end = i + 1;
      while (raw[end] !== '"') end += raw[end] === "\\" ? 2 : 1;
      ok = push(raw.slice(i, end + 1));
      i = end;
    } else if (ch === "{" || ch === "[") {
      let next = i + 1;
      while (JSON_WHITESPACE.includes(raw[next])) next += 1;
      if (raw[next] === "}" || raw[next] === "]") {
        ok = push(ch + raw[next]);
        i = next;
      } else {
        depth += 1;
        ok = push(ch) && newline();
      }
    } else if (ch === "}" || ch === "]") {
      depth -= 1;
      ok = newline() && push(ch);
    } else if (ch === ",") {
      ok = push(",") && newline();
    } else if (ch === ":") {
      ok = push(": ");
    } else {
      let end = i + 1;
      while (end < raw.length && !`${JSON_WHITESPACE},:]}`.includes(raw[end])) end += 1;
      ok = push(raw.slice(i, end));
      i = end - 1;
    }
    if (!ok) return undefined;
  }
  return out.join("");
};

/**
 * Contract 5.2 / 5.3 thresholds: highlighted up to 256 KB, plain text above, cut at 2 MB. Both apply
 * to what is shown, so JSON whose indented form would pass 2 MB is shown as recorded.
 */
export const formatBody = (raw: string, mimeType: string): FormattedBody => {
  if (raw.length > DISPLAY_LIMIT) {
    return {
      display: raw.slice(0, DISPLAY_LIMIT),
      language: "text",
      notice: `Showing the first 2 MB of ${formatBytes(raw.length)}. Copy copies the full body.`,
    };
  }
  const isJson = looksLikeJson(mimeType, raw) && isValidJson(raw);
  const display = (isJson && prettyJson(raw, DISPLAY_LIMIT)) || raw;
  if (display.length > HIGHLIGHT_LIMIT) return { display, language: "text" };
  if (isJson) return { display, language: "json" };
  const mime = baseMime(mimeType);
  if (mime.includes("html") || mime.includes("xml")) return { display, language: "html" };
  return { display, language: "text" };
};

export const MATCH_CAP = 999;

export const matchLabel = (current: number, total: number, cap: number = MATCH_CAP): string => {
  if (total === 0) return "No matches";
  const shownTotal = total > cap ? `${cap}+` : String(total);
  const shownCurrent = current > cap ? `${cap}+` : String(current);
  return `${shownCurrent} of ${shownTotal}`;
};

export const pathLabel = (url: string): string => {
  try {
    const parsed = new URL(url);
    return parsed.pathname + parsed.search || "/";
  } catch {
    return url;
  }
};
