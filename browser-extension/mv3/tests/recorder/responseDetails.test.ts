import { describe, it, afterEach, beforeEach } from "node:test";
import assert from "node:assert/strict";
import {
  buildCompletedEntry,
  buildErrorEntry,
  buildSdkEntry,
  NetworkHarEntry,
  resolveSdkStartAge,
  resolveSdkStartedAt,
  SdkNetworkPayload,
} from "../../src/service-worker/services/networkRecording/harBuilder";
import {
  buildPageDetails,
  buildWebRequestDetails,
  capDetails,
  DETAILS_CAP,
  ENTRY_POST_CAP,
  exceedsPostCap,
  HEADER_VALUE_CAP,
  IN_FLIGHT_TTL_MS,
  isTextLikeMime,
  mergeHeaders,
  normalizeUrl,
  pageRequestBody,
  pairKey,
  parseCookieHeader,
  parseSetCookie,
  REQUEST_BODY_TEXT_CAP,
  ResponseDetailsRecorder,
  responseBodyInfo,
  responseCookies,
  SIDE_RECORD_TTL_MS,
} from "../../src/service-worker/services/networkRecording/responseDetails";
import {
  acceptsResponseDetailsOptIn,
  buildBodyCaptureStartPayload,
  buildCompleteMessages,
  buildMetadataCapabilities,
  buildMetadataReply,
  buildStartReply,
  refusesSubscriber,
  senderOrigin,
} from "../../src/service-worker/services/networkRecording/groupsPort";
import { GroupedRecordingSession } from "../../src/service-worker/services/networkRecording/groupedSession";
import type { GroupsManifest, NetworkRecordingPortMessage, RecordedDetailsV1 } from "common/networkRecordingProtocol";

const T0 = 1_700_000_000_000;
const TAB = 7;

// --- Fake clock and timers ---------------------------------------------------------------------------

let clock = T0;
const realNow = Date.now;
let timers: { at: number; run: () => void; id: number }[] = [];
let timerSeq = 0;

const setTimer = (run: () => void, ms: number) => {
  const id = ++timerSeq;
  timers.push({ at: clock + ms, run, id });
  return id;
};
const clearTimer = (id: unknown) => {
  timers = timers.filter((t) => t.id !== id);
};
const advance = (ms: number) => {
  const until = clock + ms;
  for (;;) {
    const due = timers.filter((t) => t.at <= until).sort((a, b) => a.at - b.at || a.id - b.id)[0];
    if (!due) break;
    timers = timers.filter((t) => t !== due);
    clock = due.at;
    due.run();
  }
  clock = until;
};

beforeEach(() => {
  clock = T0;
  timers = [];
  Date.now = () => clock;
});
afterEach(() => {
  Date.now = realNow;
});

// --- Fixtures ----------------------------------------------------------------------------------------

const sdkPayload = (extra: Partial<SdkNetworkPayload> = {}): SdkNetworkPayload => ({
  api: "fetch",
  method: "POST",
  url: "https://app.test/api/signin",
  status: 200,
  statusText: "OK",
  requestHeaders: { "content-type": "application/json" },
  responseHeaders: { "content-type": "application/json" },
  requestData: '{"user":"a"}',
  response: '{"token":"abc"}',
  contentType: "application/json",
  responseTime: 120,
  ...extra,
});

const sideRequest = (requestId: string, extra: Record<string, unknown> = {}) => ({
  requestId,
  tabId: TAB,
  frameId: 0,
  method: "POST",
  url: "https://app.test/api/signin",
  type: "xmlhttprequest",
  timeStamp: clock,
  ...extra,
});

const completeSide = (recorder: ResponseDetailsRecorder, requestId: string, extra: Record<string, unknown> = {}) =>
  recorder.onCompleted({
    ...sideRequest(requestId, extra),
    statusCode: 200,
    responseHeaders: [
      { name: "content-type", value: "application/json" },
      { name: "Set-Cookie", value: "sid=s1; Path=/; HttpOnly" },
    ],
  });

const makeRecorder = () => {
  const delivered: NetworkHarEntry[] = [];
  const recorder = new ResponseDetailsRecorder(1, {
    deliver: (entry) => delivered.push(entry),
    setTimer,
    clearTimer,
  });
  return { recorder, delivered };
};

const pageCapture = (
  payload: SdkNetworkPayload,
  requestBody?: { text?: string; size: number; truncated?: boolean }
) => ({
  api: payload.api,
  key: pairKey(payload.method, payload.url),
  startedAt: resolveSdkStartedAt(payload),
  requestBody,
});

const asV1 = (entry: NetworkHarEntry) => entry._details as RecordedDetailsV1;

// --- Parsing -----------------------------------------------------------------------------------------

describe("cookie parsing", () => {
  it("splits a Cookie header", () => {
    assert.deepEqual(parseCookieHeader("a=1; b=2"), [
      { name: "a", value: "1" },
      { name: "b", value: "2" },
    ]);
  });

  it("keeps = inside values and returns [] for an empty header", () => {
    assert.deepEqual(parseCookieHeader("tok=a=b=="), [{ name: "tok", value: "a=b==" }]);
    assert.deepEqual(parseCookieHeader(""), []);
    assert.deepEqual(parseCookieHeader(undefined), []);
  });

  it("parses Set-Cookie attributes", () => {
    assert.deepEqual(
      parseSetCookie(
        "sid=x=1; Path=/app; Domain=.app.test; Expires=Wed, 21 Oct 2026 07:28:00 GMT; HttpOnly; Secure; SameSite=lax"
      ),
      {
        name: "sid",
        value: "x=1",
        path: "/app",
        domain: ".app.test",
        expires: "2026-10-21T07:28:00.000Z",
        httpOnly: true,
        secure: true,
        sameSite: "Lax",
      }
    );
  });

  it("turns Max-Age into expires, ahead of Expires", () => {
    const cookie = parseSetCookie("a=1; Expires=Wed, 21 Oct 2026 07:28:00 GMT; Max-Age=60", T0);
    assert.equal(cookie?.expires, new Date(T0 + 60_000).toISOString());
  });

  it("clamps a Max-Age beyond the Date range instead of throwing", () => {
    assert.equal(parseSetCookie("a=1; Max-Age=31536000000000", T0)?.expires, "+275760-09-13T00:00:00.000Z");
    assert.equal(parseSetCookie("a=1; Max-Age=-31536000000000", T0)?.expires, "-271821-04-20T00:00:00.000Z");
    assert.equal(responseCookies([{ name: "Set-Cookie", value: "a=1; Max-Age=31536000000000" }], T0).length, 1);
  });

  it("normalises SameSite casing and drops unknown values", () => {
    assert.equal(parseSetCookie("a=1; samesite=STRICT")?.sameSite, "Strict");
    assert.equal(parseSetCookie("a=1; SameSite=none")?.sameSite, "None");
    assert.equal(parseSetCookie("a=1; SameSite=weird")?.sameSite, undefined);
  });

  it("reads every Set-Cookie header, and newline-joined ones", () => {
    const cookies = responseCookies([
      { name: "Set-Cookie", value: "a=1" },
      { name: "set-cookie", value: "b=2\nc=3" },
      { name: "Content-Type", value: "x" },
    ]);
    assert.deepEqual(
      cookies.map((c) => c.name),
      ["a", "b", "c"]
    );
  });
});

describe("headers", () => {
  it("merges by name: observed value wins and a page header is never dropped", () => {
    assert.deepEqual(
      mergeHeaders(
        [
          { name: "X-Page", value: "p" },
          { name: "content-type", value: "page" },
        ],
        [
          { name: "Content-Type", value: "wire" },
          { name: "Cookie", value: "a=1" },
        ]
      ),
      [
        { name: "Content-Type", value: "wire" },
        { name: "Cookie", value: "a=1" },
        { name: "X-Page", value: "p" },
      ]
    );
  });
});

describe("URL normalisation", () => {
  it("drops the hash, encodes spaces and unicode in the query, and removes the default port", () => {
    assert.equal(normalizeUrl("https://app.test:443/api/x?q=a b#frag"), "https://app.test/api/x?q=a%20b");
    assert.equal(normalizeUrl("https://app.test/api/x?q=é"), "https://app.test/api/x?q=%C3%A9");
    assert.equal(normalizeUrl("/api/x?q=a b#f", "https://app.test/page"), "https://app.test/api/x?q=a%20b");
  });

  it("builds the same key on both sides", () => {
    assert.equal(
      pairKey("post", "/api/x?q=a b#frag", "https://app.test/"),
      pairKey("POST", "https://app.test/api/x?q=a%20b")
    );
  });
});

// --- Body state --------------------------------------------------------------------------------------

describe("body state", () => {
  const sdk = (extra: Partial<SdkNetworkPayload>) => buildSdkEntry(sdkPayload(extra), "r");

  it("R9: captured, binary, media, too-large, empty and not-captured", () => {
    assert.equal(responseBodyInfo(sdk({}), "page", "POST").state, "captured");
    assert.equal(
      responseBodyInfo(sdk({ contentType: "application/octet-stream", response: "xx" }), "page", "GET").state,
      "binary"
    );
    assert.equal(responseBodyInfo(sdk({ contentType: "image/png", response: "xx" }), "page", "GET").state, "media");
    assert.equal(
      responseBodyInfo(sdk({ contentType: "image/png", response: "" }), "page", "GET").state,
      "not-captured"
    );
    assert.equal(responseBodyInfo(sdk({ response: "", errors: [102] }), "page", "GET").state, "too-large");
    assert.equal(responseBodyInfo(sdk({ response: "" }), "page", "GET").state, "empty");
    [204, 304, 101].forEach((status) =>
      assert.equal(responseBodyInfo(sdk({ status }), "page", "GET").state, "empty", String(status))
    );
    assert.equal(responseBodyInfo(sdk({}), "page", "HEAD").state, "empty");
    assert.equal(responseBodyInfo(sdk({ status: 0 }), "page", "GET").state, "not-captured");
  });

  it("a 3xx other than 304 keeps the body it carries", () => {
    const html = { contentType: "text/html", response: "<a href=/en>English</a>" };
    assert.equal(responseBodyInfo(sdk({ status: 300, ...html }), "page", "GET").state, "captured");
    assert.equal(responseBodyInfo(sdk({ status: 302, ...html }), "page", "GET").state, "captured");
    assert.equal(responseBodyInfo(sdk({ status: 300, response: "" }), "page", "GET").state, "empty");
    assert.equal(responseBodyInfo(sdk({ status: 304, ...html }), "page", "GET").state, "empty");
  });

  it("R9: webRequest bodies are not captured", () => {
    const entry = buildCompletedEntry(
      { method: "GET", url: "https://app.test/", statusCode: 200, timeStamp: T0, type: "main_frame" } as any,
      undefined,
      "r"
    );
    assert.equal(responseBodyInfo(entry, "webRequest", "GET").state, "not-captured");
  });

  it("text-like mime types", () => {
    [
      "",
      "text/html; charset=utf-8",
      "application/json",
      "application/problem+json",
      "application/xml",
      "image/svg+xml",
      "application/javascript",
      "application/x-www-form-urlencoded",
      "application/graphql",
    ].forEach((m) => assert.equal(isTextLikeMime(m), true, m));
    ["application/octet-stream", "image/png", "application/pdf"].forEach((m) =>
      assert.equal(isTextLikeMime(m), false, m)
    );
  });

  it("R3, R4: request bodies", () => {
    assert.equal(pageRequestBody(sdk({ method: "GET", requestData: '{"q":1}' }), undefined).state, "empty");
    assert.equal(pageRequestBody(sdk({ method: "HEAD" }), undefined).state, "empty");
    const post = pageRequestBody(sdk({}), undefined);
    assert.deepEqual(post, { state: "captured", mimeType: "application/json", size: 12 });
    assert.equal(pageRequestBody(sdk({ requestData: "", errors: [101] }), undefined).state, "too-large");
    assert.deepEqual(pageRequestBody(sdk({ method: "PUT" }), { text: '{"a":1}', size: 7 }), {
      state: "captured",
      mimeType: "application/json",
      size: 7,
      text: '{"a":1}',
    });
    assert.equal(pageRequestBody(sdk({ method: "PUT" }), undefined).state, "not-captured");
    assert.equal(pageRequestBody(sdk({ method: "DELETE" }), { text: "", size: 0 }).state, "empty");
    assert.deepEqual(pageRequestBody(sdk({ method: "PUT" }), { size: 3_000_000, truncated: true }), {
      state: "too-large",
      mimeType: "application/json",
      size: 3_000_000,
    });
  });
});

// --- Pairing and hold --------------------------------------------------------------------------------

describe("pairing", () => {
  it("pairs a page capture with its complete side record and merges observed headers", () => {
    const { recorder, delivered } = makeRecorder();
    recorder.onBeforeRequest(sideRequest("1", { timeStamp: clock - 120 }));
    recorder.onBeforeSendHeaders("1", [
      { name: "Cookie", value: "sid=s0" },
      { name: "Content-Type", value: "application/json" },
    ]);
    completeSide(recorder, "1");
    const payload = sdkPayload();
    const entry = buildSdkEntry(payload, "e1");
    recorder.holdPage(entry, undefined, pageCapture(payload));
    assert.equal(delivered.length, 1);
    const details = asV1(delivered[0]);
    assert.equal(details.paired, true);
    assert.equal(details.api, "fetch");
    assert.deepEqual(details.request.cookies, [{ name: "sid", value: "s0" }]);
    assert.deepEqual(
      details.response.cookies.map((c) => [c.name, c.httpOnly]),
      [["sid", true]]
    );
    assert.equal(details.request.body.state, "captured");
    assert.equal(details.request.body.text, undefined);
  });

  it("waits for a side record that completes later", () => {
    const { recorder, delivered } = makeRecorder();
    recorder.onBeforeRequest(sideRequest("1", { timeStamp: clock - 120 }));
    const payload = sdkPayload();
    const entry = buildSdkEntry(payload, "e1");
    recorder.holdPage(entry, undefined, pageCapture(payload));
    assert.equal(delivered.length, 0);
    assert.equal(recorder.isHeld(entry), true);
    advance(200);
    completeSide(recorder, "1");
    assert.equal(recorder.isHeld(entry), false);
    assert.equal(delivered.length, 1);
    assert.equal(asV1(delivered[0]).paired, true);
  });

  it("delivers unpaired after the 1.5 s hold, with HAR-copy headers and no cookies", () => {
    const { recorder, delivered } = makeRecorder();
    const payload = sdkPayload();
    recorder.holdPage(buildSdkEntry(payload, "e1"), undefined, pageCapture(payload));
    advance(1499);
    assert.equal(delivered.length, 0);
    advance(1);
    assert.equal(delivered.length, 1);
    const details = asV1(delivered[0]);
    assert.equal(details.paired, false);
    assert.deepEqual(details.request.cookies, []);
    assert.deepEqual(details.response.headers, delivered[0].response.headers);
  });

  it("picks the nearest start, FIFO on ties, and only within ±2 s", () => {
    const { recorder, delivered } = makeRecorder();
    const payload = sdkPayload({ responseTime: 0 });
    recorder.onBeforeRequest(sideRequest("far", { timeStamp: clock - 2001 }));
    recorder.onBeforeRequest(sideRequest("tieA", { timeStamp: clock - 500 }));
    recorder.onBeforeRequest(sideRequest("tieB", { timeStamp: clock + 500 }));
    ["far", "tieA", "tieB"].forEach((id) => {
      recorder.onBeforeSendHeaders(id, [{ name: "X-Side", value: id }]);
      completeSide(recorder, id);
    });
    recorder.holdPage(buildSdkEntry(payload, "e1"), undefined, pageCapture(payload));
    recorder.holdPage(buildSdkEntry(payload, "e2"), undefined, pageCapture(payload));
    recorder.holdPage(buildSdkEntry(payload, "e3"), undefined, pageCapture(payload));
    advance(1500);
    assert.deepEqual(
      delivered.map((e) => [
        e._request_id,
        asV1(e).paired,
        asV1(e).request.headers.find((h) => h.name === "X-Side")?.value,
      ]),
      [
        ["e1", true, "tieA"],
        ["e2", true, "tieB"],
        ["e3", false, undefined],
      ]
    );
  });

  it("ignores sub-frame and non-XHR side records", () => {
    const { recorder, delivered } = makeRecorder();
    recorder.onBeforeRequest(sideRequest("1", { frameId: 3 }));
    recorder.onBeforeRequest(sideRequest("2", { type: "script" }));
    completeSide(recorder, "1");
    completeSide(recorder, "2");
    const payload = sdkPayload();
    recorder.holdPage(buildSdkEntry(payload, "e1"), undefined, pageCapture(payload));
    advance(1500);
    assert.equal(asV1(delivered[0]).paired, false);
  });

  it("pairs a relative-URL capture with a hash against its absolute side record", () => {
    const { recorder, delivered } = makeRecorder();
    recorder.onBeforeRequest(sideRequest("1", { method: "GET", url: "https://app.test/api/x?q=a%20b" }));
    completeSide(recorder, "1", { method: "GET", url: "https://app.test/api/x?q=a%20b" });
    const payload = sdkPayload({ method: "GET", url: "/api/x?q=a b#frag" });
    const entry = buildSdkEntry(payload, "e1");
    recorder.holdPage(entry, undefined, {
      api: "fetch",
      key: pairKey(payload.method, payload.url, "https://app.test/page"),
      startedAt: resolveSdkStartedAt(payload),
    });
    assert.equal(asV1(delivered[0]).paired, true);
  });
});

describe("hold order", () => {
  it("a held page capture holds back a later webRequest entry; delivery order equals receipt order", () => {
    const { recorder, delivered } = makeRecorder();
    const payload = sdkPayload();
    recorder.holdPage(buildSdkEntry(payload, "page"), undefined, pageCapture(payload));
    recorder.onBeforeRequest(sideRequest("w", { type: "script", method: "GET", url: "https://app.test/a.js" }));
    recorder.onCompleted({
      ...sideRequest("w", { type: "script", method: "GET", url: "https://app.test/a.js" }),
      statusCode: 200,
    });
    const script = buildCompletedEntry(
      { method: "GET", url: "https://app.test/a.js", statusCode: 200, timeStamp: clock, type: "script" } as any,
      undefined,
      "script"
    );
    recorder.holdWebRequest(script, undefined, "w");
    assert.equal(delivered.length, 0);
    advance(1500);
    assert.deepEqual(
      delivered.map((e) => e._request_id),
      ["page", "script"]
    );
  });

  it("a webRequest entry whose details listener fires second waits for it", () => {
    const { recorder, delivered } = makeRecorder();
    recorder.onBeforeRequest(sideRequest("w", { type: "main_frame", method: "GET", url: "https://app.test/" }));
    const doc = buildCompletedEntry(
      { method: "GET", url: "https://app.test/", statusCode: 200, timeStamp: clock, type: "main_frame" } as any,
      undefined,
      "doc"
    );
    recorder.holdWebRequest(doc, undefined, "w");
    assert.equal(delivered.length, 0);
    recorder.onCompleted({
      ...sideRequest("w", { type: "main_frame", method: "GET", url: "https://app.test/" }),
      statusCode: 200,
      responseHeaders: [{ name: "Set-Cookie", value: "a=1" }],
    });
    assert.equal(delivered.length, 1);
    assert.equal(asV1(delivered[0]).source, "webRequest");
    assert.deepEqual(asV1(delivered[0]).response.cookies, [{ name: "a", value: "1" }]);
  });

  it("flush delivers everything held; a timer firing after it delivers nothing", () => {
    const { recorder, delivered } = makeRecorder();
    const payload = sdkPayload();
    recorder.holdPage(buildSdkEntry(payload, "e1"), undefined, pageCapture(payload));
    recorder.flush();
    assert.equal(delivered.length, 1);
    assert.equal(asV1(delivered[0]).paired, false);
    advance(5000);
    assert.equal(delivered.length, 1);
  });
});

// --- Redirects ---------------------------------------------------------------------------------------

describe("redirect hops", () => {
  const redirectedFetch = (recorder: ResponseDetailsRecorder) => {
    recorder.onBeforeRequest(sideRequest("1", { url: "https://app.test/api/session", timeStamp: clock - 100 }));
    recorder.onBeforeSendHeaders("1", [
      { name: "Content-Type", value: "application/json" },
      { name: "Cookie", value: "sid=s1" },
    ]);
    recorder.onBeforeRedirect({
      ...sideRequest("1", { url: "https://app.test/api/session" }),
      statusCode: 302,
      statusLine: "HTTP/1.1 302 Found",
      responseHeaders: [
        { name: "Location", value: "confirm?sess=9" },
        { name: "Set-Cookie", value: "sess=9" },
      ],
      redirectUrl: "https://app.test/api/confirm?sess=9",
    });
    recorder.onBeforeRequest(sideRequest("1", { method: "GET", url: "https://app.test/api/confirm?sess=9" }));
    recorder.onBeforeSendHeaders("1", [{ name: "Cookie", value: "sid=s1; sess=9" }]);
    completeSide(recorder, "1", { method: "GET", url: "https://app.test/api/confirm?sess=9" });
  };

  it("builds a 302 POST→GET chain oldest first; R5 final request; hop 0 carries the body", () => {
    const { recorder, delivered } = makeRecorder();
    redirectedFetch(recorder);
    const payload = sdkPayload({
      url: "https://app.test/api/session",
      responseURL: "https://app.test/api/confirm?sess=9",
    });
    recorder.holdPage(buildSdkEntry(payload, "e1"), undefined, pageCapture(payload));
    const details = asV1(delivered[0]);
    assert.equal(details.redirects.length, 1);
    const hop = details.redirects[0];
    assert.equal(hop.request.method, "POST");
    assert.equal(hop.request.url, "https://app.test/api/session");
    assert.equal(hop.request.body.state, "captured");
    assert.equal(hop.response.status, 302);
    assert.equal(hop.response.statusText, "Found");
    assert.equal(hop.response.location, "https://app.test/api/confirm?sess=9");
    assert.deepEqual(hop.response.cookies, [{ name: "sess", value: "9" }]);
    assert.ok(hop.request.headers.some((h) => h.name === "Cookie"));
    assert.equal(details.request.method, "GET");
    assert.equal(details.request.url, "https://app.test/api/confirm?sess=9");
    assert.equal(details.request.body.state, "empty");
    assert.deepEqual(
      details.request.cookies.map((c) => c.name),
      ["sid", "sess"]
    );
  });

  it("drops internal redirects", () => {
    const { recorder, delivered } = makeRecorder();
    const doc = { type: "main_frame", method: "GET" };
    recorder.onBeforeRequest(sideRequest("1", { ...doc, url: "http://app.test/" }));
    recorder.onBeforeRedirect({
      ...sideRequest("1", { ...doc, url: "http://app.test/" }),
      statusCode: 307,
      statusLine: "HTTP/1.1 307 Internal Redirect",
      responseHeaders: [{ name: "Non-Authoritative-Reason", value: "HSTS" }],
      redirectUrl: "https://app.test/",
    });
    recorder.onBeforeRequest(sideRequest("1", { ...doc, url: "https://app.test/" }));
    recorder.onCompleted({ ...sideRequest("1", { ...doc, url: "https://app.test/" }), statusCode: 200 });
    const entry = buildCompletedEntry(
      { method: "GET", url: "https://app.test/", statusCode: 200, timeStamp: clock, type: "main_frame" } as any,
      undefined,
      "doc"
    );
    recorder.holdWebRequest(entry, undefined, "1");
    assert.deepEqual(asV1(delivered[0]).redirects, []);
  });

  it("keeps the first 20 hops and marks truncated", () => {
    const { recorder, delivered } = makeRecorder();
    const doc = { type: "main_frame", method: "GET" };
    recorder.onBeforeRequest(sideRequest("1", { ...doc, url: "https://app.test/0" }));
    for (let i = 0; i < 25; i += 1) {
      recorder.onBeforeRedirect({
        ...sideRequest("1", { ...doc, url: `https://app.test/${i}` }),
        statusCode: 301,
        responseHeaders: [{ name: "Location", value: `/${i + 1}` }],
        redirectUrl: `https://app.test/${i + 1}`,
      });
    }
    recorder.onCompleted({ ...sideRequest("1", { ...doc, url: "https://app.test/25" }), statusCode: 200 });
    const entry = buildCompletedEntry(
      { method: "GET", url: "https://app.test/25", statusCode: 200, timeStamp: clock, type: "main_frame" } as any,
      undefined,
      "doc"
    );
    recorder.holdWebRequest(entry, undefined, "1");
    const details = asV1(delivered[0]);
    assert.equal(details.redirects.length, 20);
    assert.equal(details.redirects[0].request.url, "https://app.test/0");
    assert.equal(details.redirects[1].request.url, "https://app.test/1");
    assert.equal(details.truncated, true);
  });

  it("an unpaired redirected page capture describes the request the page sent; the target stays in redirectURL", () => {
    const payload = sdkPayload({
      url: "https://app.test/a",
      responseURL: "https://app.test/b",
      requestHeaders: { "content-type": "application/json", "x-csrf": "t" },
    });
    const entry = buildSdkEntry(payload, "e");
    const details = buildPageDetails(entry, pageCapture(payload));
    assert.equal(details.paired, false);
    assert.equal(details.request.method, "POST");
    assert.equal(details.request.url, "https://app.test/a");
    assert.deepEqual(details.request.headers, entry.request.headers);
    assert.deepEqual(details.request.body, { state: "captured", mimeType: "application/json", size: 12 });
    assert.deepEqual(details.redirects, []);
    assert.equal(entry.response.redirectURL, "https://app.test/b");
  });

  it("R10: error entries have no response headers and a not-captured body", () => {
    const entry = buildErrorEntry(
      { method: "GET", url: "https://app.test/x", timeStamp: T0, type: "script", error: "net::ERR_FAILED" } as any,
      undefined,
      "r",
      "net::ERR_FAILED"
    );
    const details = buildWebRequestDetails(entry);
    assert.deepEqual(details.response.headers, []);
    assert.equal(details.response.body.state, "not-captured");
  });
});

// --- Caps --------------------------------------------------------------------------------------------

describe("caps", () => {
  const base = (): RecordedDetailsV1 => buildPageDetails(buildSdkEntry(sdkPayload(), "e"), pageCapture(sdkPayload()));

  it("cuts header values over 8 KB", () => {
    const details = base();
    details.request.headers.push({ name: "X-Big", value: "x".repeat(HEADER_VALUE_CAP + 10) });
    const capped = capDetails(details);
    assert.equal(capped.request.headers.find((h) => h.name === "X-Big")!.value.length, HEADER_VALUE_CAP);
    assert.equal(capped.truncated, true);
  });

  it("drops hops from the end to fit 256 KB", () => {
    const details = base();
    const hop: RecordedDetailsV1["redirects"][number] = {
      request: {
        method: "GET",
        url: "https://app.test/",
        headers: Array.from({ length: 10 }, (_, i) => ({ name: `h${i}`, value: "v".repeat(4000) })),
        cookies: [],
        body: { state: "empty", mimeType: "", size: 0 },
      },
      response: { status: 302, statusText: "", location: "https://app.test/", headers: [], cookies: [] },
      startedDateTime: new Date(T0).toISOString(),
    };
    details.redirects = Array.from({ length: 15 }, () => hop);
    const capped = capDetails(details);
    assert.ok(capped.redirects.length < 15);
    assert.ok(JSON.stringify(capped).length <= DETAILS_CAP);
    assert.equal(capped.truncated, true);
  });

  it("marks a non-POST body over 2 MB too-large and drops its text", () => {
    const details = base();
    details.request.body = {
      state: "captured",
      mimeType: "",
      size: REQUEST_BODY_TEXT_CAP + 1,
      text: "x".repeat(REQUEST_BODY_TEXT_CAP + 1),
    };
    const capped = capDetails(details);
    assert.deepEqual(capped.request.body, { state: "too-large", mimeType: "", size: REQUEST_BODY_TEXT_CAP + 1 });
  });

  it("measures the 2 MB body cap in UTF-8 bytes, not UTF-16 units", () => {
    const details = base();
    const text = "界".repeat(Math.floor(REQUEST_BODY_TEXT_CAP / 3) + 1);
    details.request.body = { state: "captured", mimeType: "", size: text.length * 3, text };
    const capped = capDetails(details);
    assert.deepEqual(capped.request.body, { state: "too-large", mimeType: "", size: text.length * 3 });
  });

  it("omits details still over 256 KB with no hop left to drop; the base entry is delivered as is", () => {
    const { recorder, delivered } = makeRecorder();
    const cookies = Array.from({ length: 20 }, (_, i) => ({
      name: "Set-Cookie",
      value: `c${i}=${"v".repeat(7 * 1024)}`,
    }));
    recorder.onBeforeRequest(sideRequest("1"));
    recorder.onCompleted({ ...sideRequest("1"), statusCode: 200, responseHeaders: cookies });
    const payload = sdkPayload();
    const entry = buildSdkEntry(payload, "e1");
    const unflagged = JSON.stringify(buildSdkEntry(payload, "e1"));
    recorder.holdPage(entry, undefined, pageCapture(payload));
    assert.deepEqual(delivered[0]._details, { v: 1, omitted: "budget" });
    const { _details, ...rest } = delivered[0];
    assert.equal(JSON.stringify(rest), unflagged);
  });

  it("counts truncated in the 256 KB size", () => {
    const hop: RecordedDetailsV1["redirects"][number] = {
      request: {
        method: "GET",
        url: "https://app.test/",
        headers: [],
        cookies: [],
        body: { state: "empty", mimeType: "", size: 0 },
      },
      response: { status: 302, statusText: "", location: "https://app.test/", headers: [], cookies: [] },
      startedDateTime: new Date(T0).toISOString(),
    };
    const build = (pad: number) => {
      const details = base();
      details.request.headers = [
        { name: "X-Big", value: "x".repeat(HEADER_VALUE_CAP + 1) },
        ...Array.from({ length: 30 }, (_, i) => ({ name: `F${i}`, value: "f".repeat(HEADER_VALUE_CAP) })),
        { name: "Pad", value: "p".repeat(pad) },
      ];
      details.redirects = [hop];
      return details;
    };
    const { truncated: _flag, ...unflagged } = capDetails(build(0));
    assert.equal(unflagged.redirects.length, 1);
    const capped = capDetails(build(DETAILS_CAP - 5 - JSON.stringify(unflagged).length));
    assert.equal(capped.truncated, true);
    assert.equal(capped.redirects.length, 0);
    assert.ok(JSON.stringify(capped).length <= DETAILS_CAP);
  });

  it("leaves a small object untouched, without truncated", () => {
    assert.equal(capDetails(base()).truncated, undefined);
  });

  it("omits details once the 32 MB per-recording budget is spent", () => {
    const { recorder, delivered } = makeRecorder();
    const text = "x".repeat(REQUEST_BODY_TEXT_CAP - 10);
    for (let i = 0; i < 20; i += 1) {
      const payload = sdkPayload({ method: "PUT" });
      recorder.holdPage(buildSdkEntry(payload, `e${i}`), undefined, pageCapture(payload, { text, size: text.length }));
    }
    recorder.flush();
    const omitted = delivered.filter((e) => (e._details as any).omitted === "budget");
    assert.ok(omitted.length > 0 && omitted.length < 20);
    assert.ok(delivered.every((e) => e.request.method === "PUT"));
  });

  it("a response near maxPayloadSize plus a large PUT body stays under 24 MB; the base entry is delivered", () => {
    const { recorder, delivered } = makeRecorder();
    const response = "r".repeat(23 * 1024 * 1024);
    const body = "b".repeat(REQUEST_BODY_TEXT_CAP - 1);
    const payload = sdkPayload({ method: "PUT", response });
    const entry = buildSdkEntry(payload, "big");
    const unflagged = JSON.stringify(buildSdkEntry(payload, "big"));
    recorder.holdPage(entry, undefined, pageCapture(payload, { text: body, size: body.length }));
    recorder.flush();
    assert.equal(delivered.length, 1);
    assert.deepEqual(delivered[0]._details, { v: 1, omitted: "budget" });
    assert.ok(JSON.stringify(delivered[0]).length < ENTRY_POST_CAP);
    const { _details, ...rest } = delivered[0];
    assert.equal(JSON.stringify(rest), unflagged);
    assert.equal(exceedsPostCap(buildSdkEntry(sdkPayload(), "s"), 1000), false);
  });
});

// --- START, reply and metadata ----------------------------------------------------------------------

describe("START opt-in", () => {
  it("accepts true as 1 and positive integers, capped at the supported version", () => {
    assert.equal(acceptsResponseDetailsOptIn({ responseDetails: true }, true), 1);
    assert.equal(acceptsResponseDetailsOptIn({ responseDetails: 1 }, true), 1);
    assert.equal(acceptsResponseDetailsOptIn({ responseDetails: 3 }, true), 1);
  });

  it("rejects false, 0, strings, fractions and absence", () => {
    [false, 0, "true", "1", 1.5, -1, null, undefined].forEach((value) =>
      assert.equal(acceptsResponseDetailsOptIn({ responseDetails: value }, true), 0, String(value))
    );
    assert.equal(acceptsResponseDetailsOptIn({}, true), 0);
  });

  it("needs extraHeaders", () => {
    assert.equal(acceptsResponseDetailsOptIn({ responseDetails: 1 }, false), 0);
  });

  it("echoes the version only when accepted; otherwise the reply is today's", () => {
    assert.deepEqual(
      buildStartReply({ targetTabId: 1, openedMode: "tab", groupsEnabled: true, responseDetailsVersion: 1 }),
      {
        success: true,
        targetTabId: 1,
        openedMode: "tab",
        groups: true,
        responseDetails: 1,
      }
    );
    const legacy = JSON.stringify({ success: true, targetTabId: 1, openedMode: "tab" });
    assert.equal(
      JSON.stringify(
        buildStartReply({ targetTabId: 1, openedMode: "tab", groupsEnabled: false, responseDetailsVersion: 0 })
      ),
      legacy
    );
    assert.equal(JSON.stringify(buildStartReply({ targetTabId: 1, openedMode: "tab", groupsEnabled: false })), legacy);
  });
});

describe("START page payload", () => {
  it("carries responseDetails only for an accepted recording; otherwise it is today's payload", () => {
    assert.equal(
      JSON.stringify(buildBodyCaptureStartPayload(50 * 1024 * 1024)),
      JSON.stringify({ maxPayloadSize: 50 * 1024 * 1024, ignoreMediaResponse: true })
    );
    assert.equal(
      JSON.stringify(buildBodyCaptureStartPayload(10, 0)),
      JSON.stringify({ maxPayloadSize: 10, ignoreMediaResponse: true })
    );
    assert.deepEqual(buildBodyCaptureStartPayload(10, 1), {
      maxPayloadSize: 10,
      ignoreMediaResponse: true,
      responseDetails: 1,
    });
  });
});

describe("metadata", () => {
  it("advertises capabilities.responseDetails: 1 only where supported", () => {
    assert.deepEqual(buildMetadataCapabilities(true), { capabilities: { responseDetails: 1 } });
    assert.deepEqual(buildMetadataCapabilities(false), {});
  });

  it("carries the capability in both the success and the failure reply, after today's keys", () => {
    const success = { name: "Requestly", version: "26.12.1", isExtensionEnabled: true, incognitoAllowed: true };
    const failure = { name: "Requestly", version: "26.12.1", isExtensionEnabled: false, incognitoAllowed: false };
    [success, failure].forEach((base) => {
      assert.equal(
        JSON.stringify(buildMetadataReply(base, true)),
        JSON.stringify({ ...base, capabilities: { responseDetails: 1 } })
      );
      assert.equal(JSON.stringify(buildMetadataReply(base, false)), JSON.stringify(base));
    });
  });
});

describe("subscribe origin bind", () => {
  it("reads the sender's origin, falling back to its URL", () => {
    assert.equal(
      senderOrigin({ origin: "https://load.bsstag.com", url: "https://other.test/x" }),
      "https://load.bsstag.com"
    );
    assert.equal(senderOrigin({ url: "http://localhost:3099/dock.html?x=1" }), "http://localhost:3099");
    assert.equal(senderOrigin({ url: "not a url" }), undefined);
    assert.equal(senderOrigin(undefined), undefined);
  });

  it("a details recording answers only the origin that started it", () => {
    const bound = "https://load.bsstag.com";
    assert.equal(refusesSubscriber(bound, bound), false);
    assert.equal(refusesSubscriber(bound, "https://evil.browserstack.com"), true);
    assert.equal(refusesSubscriber(bound, "http://load.bsstag.com"), true);
    assert.equal(refusesSubscriber(bound, undefined), true);
  });

  it("a details recording started without an origin answers nobody", () => {
    assert.equal(refusesSubscriber("", ""), true);
    assert.equal(refusesSubscriber("", "https://load.bsstag.com"), true);
  });

  it("a recording without details keeps today's behaviour for every origin", () => {
    ["https://load.bsstag.com", "https://other.browserstack.com", undefined].forEach((origin) =>
      assert.equal(refusesSubscriber(undefined, origin), false)
    );
  });
});

// --- Non-POST request bodies, from the page payload to _details --------------------------------------

describe("captured request bodies", () => {
  // index.ts passes the payload's copy to the recorder as-is.
  const putCapture = (payload: SdkNetworkPayload) => ({
    ...pageCapture(payload),
    requestBody: payload.requestBodyDetails,
  });
  const putPayload = (
    requestBodyDetails?: SdkNetworkPayload["requestBodyDetails"],
    extra: Partial<SdkNetworkPayload> = {}
  ) =>
    sdkPayload({
      api: "xmlhttprequest",
      method: "PUT",
      url: "https://app.test/api/items/1",
      requestData: { q: "1" },
      ...(requestBodyDetails ? { requestBodyDetails } : {}),
      ...extra,
    });

  it("the base entry ignores the copy (I1)", () => {
    const withCopy = buildSdkEntry(putPayload({ text: '{"name":"x"}', size: 12 }), "e");
    const without = buildSdkEntry(putPayload(), "e");
    assert.equal(JSON.stringify(withCopy), JSON.stringify(without));
  });

  it("a non-POST page capture gets _details.request.body from the copy; postData keeps today's value", () => {
    const { recorder, delivered } = makeRecorder();
    const payload = putPayload({ text: '{"name":"x"}', size: 12 });
    const entry = buildSdkEntry(payload, "e");
    const postData = JSON.stringify(entry.request.postData);
    recorder.holdPage(entry, undefined, putCapture(payload));
    advance(1500);
    assert.deepEqual(asV1(delivered[0]).request.body, {
      state: "captured",
      mimeType: "application/json",
      size: 12,
      text: '{"name":"x"}',
    });
    assert.equal(JSON.stringify(delivered[0].request.postData), postData);
  });

  it("a copy over 2 MB is too-large with its size and no text; no copy is not-captured", () => {
    const { recorder, delivered } = makeRecorder();
    const big = putPayload({ size: REQUEST_BODY_TEXT_CAP + 5, truncated: true });
    recorder.holdPage(buildSdkEntry(big, "big"), undefined, putCapture(big));
    const none = putPayload();
    recorder.holdPage(buildSdkEntry(none, "none"), undefined, putCapture(none));
    recorder.flush();
    assert.deepEqual(asV1(delivered[0]).request.body, {
      state: "too-large",
      mimeType: "application/json",
      size: REQUEST_BODY_TEXT_CAP + 5,
    });
    assert.equal(asV1(delivered[1]).request.body.state, "not-captured");
  });

  it("a redirected PUT carries the copy on redirects[0]; a 307 keeps it on the final request", () => {
    const { recorder, delivered } = makeRecorder();
    const side = { method: "PUT", url: "https://app.test/api/items/1", timeStamp: clock - 100 };
    recorder.onBeforeRequest(sideRequest("9", side));
    recorder.onBeforeRedirect({
      ...sideRequest("9", side),
      statusCode: 307,
      statusLine: "HTTP/1.1 307 Temporary Redirect",
      responseHeaders: [{ name: "Location", value: "/api/items/1/v2" }],
      redirectUrl: "https://app.test/api/items/1/v2",
    });
    recorder.onBeforeRequest(sideRequest("9", { method: "PUT", url: "https://app.test/api/items/1/v2" }));
    completeSide(recorder, "9", { method: "PUT", url: "https://app.test/api/items/1/v2" });
    const payload = putPayload({ text: "a=1", size: 3 }, { responseURL: "https://app.test/api/items/1/v2" });
    recorder.holdPage(buildSdkEntry(payload, "r"), undefined, putCapture(payload));
    const details = asV1(delivered[0]);
    assert.equal(details.paired, true);
    assert.equal(details.redirects[0].request.body.text, "a=1");
    assert.equal(details.request.url, "https://app.test/api/items/1/v2");
    assert.equal(details.request.body.text, "a=1");
  });

  const redirectedPut = (statuses: number[]) => {
    const { recorder, delivered } = makeRecorder();
    const urls = statuses.map((_, i) => `https://app.test/api/items/1/${i}`);
    const finalUrl = "https://app.test/api/items/1/final";
    recorder.onBeforeRequest(sideRequest("9", { method: "PUT", url: urls[0], timeStamp: clock - 100 }));
    statuses.forEach((statusCode, i) => {
      const next = urls[i + 1] ?? finalUrl;
      recorder.onBeforeRedirect({
        ...sideRequest("9", { method: "PUT", url: urls[i] }),
        statusCode,
        statusLine: `HTTP/1.1 ${statusCode} Redirect`,
        responseHeaders: [{ name: "Location", value: next }],
        redirectUrl: next,
      });
    });
    completeSide(recorder, "9", { url: finalUrl });
    const payload = putPayload({ text: "a=1", size: 3 }, { url: urls[0], responseURL: finalUrl });
    recorder.holdPage(buildSdkEntry(payload, "r"), undefined, putCapture(payload));
    return asV1(delivered[0]);
  };

  it("a PUT keeps its body across a 301 or 302, which keep the method", () => {
    [301, 302].forEach((status) => {
      const details = redirectedPut([status]);
      assert.equal(details.request.method, "PUT", String(status));
      assert.equal(details.request.body.text, "a=1", String(status));
    });
  });

  it("the body carries across every method-keeping hop, not just the first", () => {
    const details = redirectedPut([302, 301, 307]);
    assert.deepEqual(
      details.redirects.map((hop) => hop.request.body.text),
      ["a=1", "a=1", "a=1"]
    );
    assert.equal(details.request.body.text, "a=1");
  });

  it("a 303 turns the PUT into a GET with no body", () => {
    const details = redirectedPut([303]);
    assert.equal(details.request.method, "GET");
    assert.equal(details.request.body.state, "empty");
  });
});

describe("side record retention", () => {
  const inFlight = (recorder: ResponseDetailsRecorder) => {
    recorder.onBeforeRequest(sideRequest("1", { timeStamp: clock }));
    recorder.onBeforeRedirect({
      ...sideRequest("1"),
      statusCode: 307,
      statusLine: "HTTP/1.1 307 Temporary Redirect",
      responseHeaders: [{ name: "Location", value: "/api/signin/v2" }],
      redirectUrl: "https://app.test/api/signin/v2",
    });
  };

  it("keeps a slow request in flight past a minute, with its redirect chain", () => {
    const { recorder, delivered } = makeRecorder();
    inFlight(recorder);
    advance(5 * 60_000);
    recorder.sweep(clock);
    completeSide(recorder, "1", { url: "https://app.test/api/signin/v2", timeStamp: clock });
    const payload = sdkPayload({ responseURL: "https://app.test/api/signin/v2", responseTime: 5 * 60_000 });
    recorder.holdPage(buildSdkEntry(payload, "e"), undefined, pageCapture(payload));
    const details = asV1(delivered[0]);
    assert.equal(details.paired, true);
    assert.equal(details.redirects.length, 1);
  });

  it("drops an in-flight record that never finishes after ten minutes", () => {
    const { recorder } = makeRecorder();
    inFlight(recorder);
    advance(IN_FLIGHT_TTL_MS);
    recorder.sweep(clock);
    assert.equal((recorder as any).records.size, 1);
    advance(1);
    recorder.sweep(clock);
    assert.equal((recorder as any).records.size, 0);
  });

  it("drops a finished record a minute after it completed, not after it started", () => {
    const { recorder } = makeRecorder();
    inFlight(recorder);
    advance(2 * 60_000);
    completeSide(recorder, "1", { timeStamp: clock });
    advance(SIDE_RECORD_TTL_MS);
    recorder.sweep(clock);
    assert.equal((recorder as any).records.size, 1);
    advance(1);
    recorder.sweep(clock);
    assert.equal((recorder as any).records.size, 0);
  });
});

// --- webRequest request bodies -----------------------------------------------------------------------

describe("webRequest request bodies", () => {
  const utf8 = (text: string) => new TextEncoder().encode(text).buffer as ArrayBuffer;

  const navigation = (
    recorder: ResponseDetailsRecorder,
    requestId: string,
    requestBody: unknown,
    { method = "POST", contentType = "application/x-www-form-urlencoded" as string | null } = {}
  ) => {
    const event = sideRequest(requestId, {
      type: "main_frame",
      method,
      url: "https://app.test/api/form",
      requestBody,
    });
    recorder.onBeforeRequest(event as any);
    recorder.onBeforeSendHeaders(requestId, contentType ? [{ name: "Content-Type", value: contentType }] : []);
    recorder.onCompleted({
      ...event,
      statusCode: 200,
      responseHeaders: [{ name: "content-type", value: "text/html" }],
    });
    const entry = buildCompletedEntry(
      { method, url: event.url, statusCode: 200, timeStamp: clock, type: "main_frame" } as any,
      undefined,
      `doc-${requestId}`
    );
    recorder.holdWebRequest(entry, undefined, requestId);
    return entry;
  };

  it("a form POST navigation carries its body as an urlencoded string, repeated keys in order", () => {
    const { recorder, delivered } = makeRecorder();
    navigation(recorder, "f", { formData: { a: ["1", "2"], q: ["x y&z"] } });
    const body = asV1(delivered[0]).request.body;
    assert.deepEqual(body, {
      state: "captured",
      mimeType: "application/x-www-form-urlencoded",
      size: 17,
      text: "a=1&a=2&q=x+y%26z",
    });
    assert.equal(delivered[0].request.postData, undefined);
  });

  it("raw JSON parts are joined and captured with the request's content type", () => {
    const { recorder, delivered } = makeRecorder();
    navigation(
      recorder,
      "j",
      { raw: [{ bytes: utf8('{"name":') }, { bytes: utf8('"zoë"}') }] },
      { method: "PUT", contentType: "application/json" }
    );
    const body = asV1(delivered[0]).request.body;
    assert.deepEqual(body, { state: "captured", mimeType: "application/json", size: 15, text: '{"name":"zoë"}' });
  });

  it("invalid UTF-8 or control bytes are binary, without text", () => {
    const { recorder, delivered } = makeRecorder();
    navigation(
      recorder,
      "b1",
      { raw: [{ bytes: new Uint8Array([0xff, 0xfe, 0x00]).buffer }] },
      {
        contentType: "application/octet-stream",
      }
    );
    navigation(recorder, "b2", { raw: [{ bytes: utf8("PK\u0003\u0004abc") }] }, { contentType: "" });
    assert.deepEqual(asV1(delivered[0]).request.body, {
      state: "binary",
      mimeType: "application/octet-stream",
      size: 3,
    });
    assert.deepEqual(asV1(delivered[1]).request.body, { state: "binary", mimeType: "", size: 7 });
  });

  it("a body over 2 MB is too-large with its size and no text", () => {
    const { recorder, delivered } = makeRecorder();
    const big = "x".repeat(REQUEST_BODY_TEXT_CAP + 1);
    navigation(recorder, "t1", { formData: { v: [big] } });
    navigation(recorder, "t2", { raw: [{ bytes: utf8(big) }] }, { contentType: "text/plain" });
    const formBody = asV1(delivered[0]).request.body;
    const rawBody = asV1(delivered[1]).request.body;
    assert.equal(formBody.state, "too-large");
    assert.equal(formBody.size, big.length + 2);
    assert.equal(formBody.text, undefined);
    assert.deepEqual(rawBody, { state: "too-large", mimeType: "text/plain", size: big.length });
  });

  it("an error, a file part or no body is not-captured; an empty body is empty", () => {
    const { recorder, delivered } = makeRecorder();
    navigation(recorder, "e1", { error: "Unknown error." });
    navigation(recorder, "e2", { raw: [{ bytes: utf8("a") }, { file: "/tmp/upload.bin" }] });
    navigation(recorder, "e3", undefined);
    navigation(recorder, "e4", { raw: [{ bytes: new ArrayBuffer(0) }] });
    assert.deepEqual(
      delivered.map((e) => asV1(e).request.body.state),
      ["not-captured", "not-captured", "not-captured", "empty"]
    );
    assert.ok(delivered.slice(0, 3).every((e) => asV1(e).request.body.text === undefined));
  });

  it("form data with no request Content-Type is not-captured, not labelled urlencoded", () => {
    const { recorder, delivered } = makeRecorder();
    navigation(recorder, "nc", { formData: { a: ["1"] } }, { contentType: null });
    assert.deepEqual(asV1(delivered[0]).request.body, { state: "not-captured", mimeType: "", size: -1 });
  });

  it("a multipart form POST is not-captured with its own content type, not rebuilt as urlencoded", () => {
    const { recorder, delivered } = makeRecorder();
    const multipart = "multipart/form-data; boundary=----x";
    navigation(recorder, "m", { formData: { file: ["photo.png"], a: ["1"] } }, { contentType: multipart });
    assert.deepEqual(asV1(delivered[0]).request.body, { state: "not-captured", mimeType: multipart, size: -1 });
  });

  it("GET is unchanged: empty, whatever the event carries", () => {
    const { recorder, delivered } = makeRecorder();
    navigation(recorder, "g", { formData: { a: ["1"] } }, { method: "GET" });
    assert.deepEqual(asV1(delivered[0]).request.body, { state: "empty", mimeType: "", size: 0 });
  });

  it("a form POST redirected with 302 keeps the body on redirects[0]; the final GET is empty", () => {
    const { recorder, delivered } = makeRecorder();
    const event = sideRequest("r", {
      type: "main_frame",
      url: "https://app.test/api/form",
      requestBody: { formData: { a: ["1"] } },
    });
    recorder.onBeforeRequest(event as any);
    recorder.onBeforeSendHeaders("r", [{ name: "Content-Type", value: "application/x-www-form-urlencoded" }]);
    recorder.onBeforeRedirect({
      ...event,
      statusCode: 302,
      statusLine: "HTTP/1.1 302 Found",
      responseHeaders: [{ name: "Location", value: "/done" }],
      redirectUrl: "https://app.test/done",
    });
    recorder.onBeforeRequest(sideRequest("r", { type: "main_frame", method: "GET", url: "https://app.test/done" }));
    recorder.onCompleted({
      ...sideRequest("r", { type: "main_frame", method: "GET", url: "https://app.test/done" }),
      statusCode: 200,
    });
    const entry = buildCompletedEntry(
      { method: "GET", url: "https://app.test/done", statusCode: 200, timeStamp: clock, type: "main_frame" } as any,
      undefined,
      "doc"
    );
    recorder.holdWebRequest(entry, undefined, "r");
    const details = asV1(delivered[0]);
    assert.equal(details.redirects[0].request.body.text, "a=1");
    assert.equal(details.redirects[0].request.body.mimeType, "application/x-www-form-urlencoded");
    assert.equal(details.request.body.state, "empty");
  });

  it("a page capture's own body wins: XHR side records never take the webRequest body", () => {
    const { recorder, delivered } = makeRecorder();
    const post = sdkPayload();
    recorder.onBeforeRequest(sideRequest("x1", { requestBody: { raw: [{ bytes: utf8("from-webRequest") }] } }) as any);
    completeSide(recorder, "x1");
    recorder.holdPage(buildSdkEntry(post, "p1"), undefined, pageCapture(post));
    const put = sdkPayload({ method: "PUT", url: "https://app.test/api/items/1" });
    recorder.onBeforeRequest(
      sideRequest("x2", {
        method: "PUT",
        url: put.url,
        requestBody: { raw: [{ bytes: utf8("from-webRequest") }] },
      }) as any
    );
    completeSide(recorder, "x2", { method: "PUT", url: put.url });
    recorder.holdPage(buildSdkEntry(put, "p2"), undefined, pageCapture(put, { text: '{"name":"x"}', size: 12 }));
    const [postDetails, putDetails] = delivered.map(asV1);
    assert.equal(postDetails.paired, true);
    assert.deepEqual(postDetails.request.body, { state: "captured", mimeType: "application/json", size: 12 });
    assert.equal(putDetails.paired, true);
    assert.equal(putDetails.request.body.text, '{"name":"x"}');
  });

  it("captured text counts toward the 32 MB per-recording budget", () => {
    const { recorder, delivered } = makeRecorder();
    const value = "y".repeat(REQUEST_BODY_TEXT_CAP - 10);
    for (let i = 0; i < 20; i += 1) navigation(recorder, `bud${i}`, { formData: { v: [value] } });
    const omitted = delivered.filter((e) => (e._details as any).omitted === "budget");
    assert.ok(omitted.length > 0 && omitted.length < 20);
    assert.ok(delivered.every((e) => e.request.method === "POST" && e.request.postData === undefined));
  });
});

// --- Invariant I1 ------------------------------------------------------------------------------------

// Mirrors index.ts: build, file and store at receipt; deliver directly, or through the recorder.
const runRecording = (flagged: boolean, grouped: boolean) => {
  let ids = 0;
  const port: NetworkRecordingPortMessage[] = [];
  const panel: { entry: NetworkHarEntry; groupId?: string }[] = [];
  const entries: NetworkHarEntry[] = [];
  let active = true;
  const session = grouped
    ? new GroupedRecordingSession(
        TAB,
        T0,
        { post: (messages) => port.push(...messages), notifyPanel: () => {} },
        { now: () => clock, monotonicNow: () => clock - T0, newId: () => `g-${++ids}` }
      )
    : undefined;
  const deliver = (entry: NetworkHarEntry, groupId?: string) => {
    if (!active) return;
    panel.push({ entry, groupId });
    port.push({ type: "entry", entry });
  };
  const recorder = flagged ? new ResponseDetailsRecorder(1, { deliver, setTimer, clearTimer }) : undefined;
  let requestIds = 0;
  const nextId = () => `req-${++requestIds}`;

  const record = (
    entry: NetworkHarEntry,
    startedAt: number,
    hold: (r: ResponseDetailsRecorder, g?: string) => void
  ) => {
    let groupId: string | undefined;
    if (session) {
      const filed = session.file(entry._request_id as string, startedAt);
      if (filed === null) return;
      groupId = filed;
    }
    entries.push(entry);
    if (recorder) hold(recorder, groupId);
    else deliver(entry, groupId);
  };

  const page = (payload: SdkNetworkPayload) => {
    const startedAt = resolveSdkStartedAt(payload);
    const capture = {
      api: payload.api,
      key: pairKey(payload.method, payload.url),
      startedAt,
      requestBody: payload.requestBodyDetails,
    };
    if (session) {
      const entry = buildSdkEntry(payload, nextId(), startedAt);
      record(entry, session.msAgo(resolveSdkStartAge(payload, startedAt, clock, clock - T0)), (r, g) =>
        r.holdPage(entry, g, capture)
      );
      return;
    }
    const entry = buildSdkEntry(payload, nextId());
    record(entry, Date.now(), (r, g) => r.holdPage(entry, g, capture));
  };

  const webRequest = (
    requestId: string,
    url: string,
    {
      method = "GET",
      type = "script",
      requestBody,
      requestHeaders = [],
    }: {
      method?: string;
      type?: string;
      requestBody?: unknown;
      requestHeaders?: { name: string; value: string }[];
    } = {}
  ) => {
    const event = { requestId, tabId: TAB, frameId: 0, method, url, type, timeStamp: clock - 30 };
    recorder?.onBeforeRequest({ ...event, requestBody } as any);
    if (requestHeaders.length) recorder?.onBeforeSendHeaders(requestId, requestHeaders);
    recorder?.onCompleted({ ...event, timeStamp: clock, statusCode: 200, responseHeaders: [] });
    const entry = buildCompletedEntry(
      { ...event, timeStamp: clock, statusCode: 200, responseHeaders: [] } as any,
      { startTime: clock - 30, requestHeaders: [] },
      nextId()
    );
    const startedAt = session ? session.fromWallClock(clock - 30) : clock - 30;
    record(entry, startedAt, (r, g) => r.holdWebRequest(entry, g, requestId));
  };

  const stop = () => {
    recorder?.flush();
    const manifest: GroupsManifest | undefined = session?.finish();
    const summary = { totalCount: entries.length, ...(manifest ? { manifest } : {}) };
    port.push(...buildCompleteMessages(manifest));
    active = false;
    return summary;
  };

  return { page, webRequest, stop, port, panel };
};

const stripDetails = <T>(value: T): T =>
  JSON.parse(JSON.stringify(value), (key, v) => (key === "_details" ? undefined : v));

const script = (flagged: boolean, grouped: boolean, stopWhileHeld = false) => {
  const run = runRecording(flagged, grouped);
  advance(1000);
  run.page(sdkPayload());
  advance(100);
  run.webRequest("w1", "https://app.test/a.js");
  if (!stopWhileHeld) advance(1500);
  advance(200);
  // The page script sends the body copy only when START asked for details.
  run.page(
    sdkPayload({
      method: "PUT",
      url: "https://app.test/api/items/1",
      ...(flagged ? { requestBodyDetails: { text: '{"name":"x"}', size: 12 } } : {}),
    })
  );
  advance(100);
  run.page(sdkPayload({ method: "GET", url: "https://app.test/api/user/profile", requestData: undefined }));
  advance(stopWhileHeld ? 300 : 1600);
  const summary = run.stop();
  advance(5000);
  return { ...run, summary };
};

describe("invariant I1", () => {
  for (const grouped of [false, true]) {
    const mode = grouped ? "grouped" : "flat";

    it(`${mode}: the flagged run without _details deep-equals the unflagged run`, () => {
      const plain = script(false, grouped);
      clock = T0;
      timers = [];
      const flagged = script(true, grouped);
      assert.ok(flagged.panel.every(({ entry }) => entry._details !== undefined));
      assert.equal(flagged.port.filter((m) => m.type === "entry").length, 4);
      assert.equal(asV1(flagged.panel[2].entry).request.body.text, '{"name":"x"}');
      assert.deepEqual(stripDetails(flagged.port), stripDetails(plain.port));
      assert.deepEqual(stripDetails(flagged.panel), stripDetails(plain.panel));
      assert.deepEqual(flagged.summary, plain.summary);
    });

    it(`${mode}: a form POST document is unchanged by the flag apart from _details; unflagged has none`, () => {
      const go = (flagged: boolean) => {
        const run = runRecording(flagged, grouped);
        advance(1000);
        run.webRequest("d1", "https://app.test/api/form", {
          method: "POST",
          type: "main_frame",
          requestBody: { formData: { a: ["1", "2"] } },
          requestHeaders: [{ name: "Content-Type", value: "application/x-www-form-urlencoded" }],
        });
        advance(100);
        return { ...run, summary: run.stop() };
      };
      const plain = go(false);
      clock = T0;
      timers = [];
      const flagged = go(true);
      assert.equal(plain.panel[0].entry._details, undefined);
      assert.equal(plain.panel[0].entry.request.postData, undefined);
      assert.equal(asV1(flagged.panel[0].entry).request.body.text, "a=1&a=2");
      assert.deepEqual(stripDetails(flagged.port), stripDetails(plain.port));
      assert.deepEqual(stripDetails(flagged.panel), stripDetails(plain.panel));
      assert.deepEqual(flagged.summary, plain.summary);
    });

    it(`${mode}: Stop while an entry is held delivers it before complete, in the manifest and the count`, () => {
      const plain = script(false, grouped, true);
      clock = T0;
      timers = [];
      const flagged = script(true, grouped, true);
      const types = flagged.port.map((m) => m.type);
      assert.equal(types[types.length - 1], "complete");
      assert.equal(types.filter((t) => t === "entry").length, 4);
      assert.ok(types.lastIndexOf("entry") < types.indexOf("complete"));
      assert.equal(flagged.summary.totalCount, 4);
      if (grouped) {
        const manifest = flagged.summary.manifest!;
        assert.equal(manifest.groups[0].requestIds.length, 4);
      }
      assert.deepEqual(stripDetails(flagged.port), stripDetails(plain.port));
      assert.deepEqual(flagged.summary, plain.summary);
    });
  }
});
