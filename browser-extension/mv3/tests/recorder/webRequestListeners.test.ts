import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  addRequestBodyListener,
  listenerOptions,
  RecorderHandlers,
  RecorderListeners,
} from "../../src/service-worker/services/networkRecording/webRequestListeners";
import {
  buildCompletedEntry,
  buildErrorEntry,
  isCorsPreflight,
} from "../../src/service-worker/services/networkRecording/harBuilder";
import {
  buildWebRequestDetails,
  ResponseDetailsRecorder,
} from "../../src/service-worker/services/networkRecording/responseDetails";

// --- Fake chrome.webRequest ------------------------------------------------------------------------

interface Registration {
  callback: (details: any) => void;
  filter: { urls: string[]; tabId?: number };
  spec?: string[];
}

const fakeEvent = () => {
  const registrations: Registration[] = [];
  return {
    registrations,
    addCalls: 0,
    removeCalls: 0,
    addListener(callback: (details: any) => void, filter: Registration["filter"], spec?: string[]) {
      this.addCalls++;
      registrations.push({ callback, filter, spec });
    },
    removeListener(callback: (details: any) => void) {
      this.removeCalls++;
      const index = registrations.findIndex((r) => r.callback === callback);
      if (index !== -1) registrations.splice(index, 1);
    },
    hasListener(callback: (details: any) => void) {
      return registrations.some((r) => r.callback === callback);
    },
    dispatch(details: { tabId: number }) {
      registrations
        .filter((r) => r.filter.tabId === undefined || r.filter.tabId === details.tabId)
        .forEach((r) => r.callback(details));
    },
  };
};

const EVENTS = [
  "onBeforeRequest",
  "onBeforeRedirect",
  "onBeforeSendHeaders",
  "onCompleted",
  "onErrorOccurred",
] as const;

const fakeWebRequest = () => {
  const api: Record<string, ReturnType<typeof fakeEvent>> = {};
  EVENTS.forEach((name) => (api[name] = fakeEvent()));
  return api;
};

const countingHandlers = () => {
  const calls: Record<string, number> = {};
  const handlers = {} as RecorderHandlers;
  EVENTS.forEach((name) => {
    calls[name] = 0;
    (handlers as any)[name] = () => calls[name]++;
  });
  return { handlers, calls };
};

const setup = () => {
  const api = fakeWebRequest();
  const { handlers, calls } = countingHandlers();
  const listeners = new RecorderListeners(() => api as any, handlers);
  return { api, listeners, calls };
};

const specs = (api: ReturnType<typeof fakeWebRequest>) => {
  const out: Record<string, (string[] | undefined)[]> = {};
  EVENTS.forEach((name) => (out[name] = api[name].registrations.map((r) => r.spec)));
  return out;
};

describe("recorder webRequest listeners", () => {
  it("registers one listener per event, with today's options when no details recording runs", () => {
    const { api, listeners } = setup();
    listeners.ensure(false);
    listeners.ensure(false);
    assert.deepEqual(specs(api), {
      onBeforeRequest: [undefined],
      onBeforeRedirect: [undefined],
      onBeforeSendHeaders: [["requestHeaders"]],
      onCompleted: [["responseHeaders"]],
      onErrorOccurred: [undefined],
    });
    EVENTS.forEach((name) => assert.deepEqual(api[name].registrations[0].filter, { urls: ["<all_urls>"] }));
    assert.equal(listeners.extraHeaders, false);
  });

  it("re-registers with extraHeaders when the first details recording starts", () => {
    const { api, listeners } = setup();
    listeners.ensure(false);
    listeners.ensure(true);
    assert.deepEqual(specs(api), {
      onBeforeRequest: [undefined],
      onBeforeRedirect: [["responseHeaders", "extraHeaders"]],
      onBeforeSendHeaders: [["requestHeaders", "extraHeaders"]],
      onCompleted: [["responseHeaders", "extraHeaders"]],
      onErrorOccurred: [undefined],
    });
    EVENTS.forEach((name) => assert.equal(api[name].removeCalls, 1, name));
    assert.equal(listeners.extraHeaders, true);
  });

  it("registers with extraHeaders straight away when the first recording is a details one", () => {
    const { api, listeners } = setup();
    listeners.ensure(true);
    EVENTS.forEach((name) => {
      assert.equal(api[name].addCalls, 1, name);
      assert.equal(api[name].removeCalls, 0, name);
    });
    assert.deepEqual(specs(api).onCompleted, [["responseHeaders", "extraHeaders"]]);
  });

  it("re-registers without extraHeaders once the last details recording ends", () => {
    const { api, listeners } = setup();
    listeners.ensure(true);
    listeners.ensure(true);
    EVENTS.forEach((name) => assert.equal(api[name].addCalls, 1, name));
    listeners.ensure(false);
    assert.equal(listeners.extraHeaders, false);
    assert.deepEqual(specs(api), {
      onBeforeRequest: [undefined],
      onBeforeRedirect: [undefined],
      onBeforeSendHeaders: [["requestHeaders"]],
      onCompleted: [["responseHeaders"]],
      onErrorOccurred: [undefined],
    });
    EVENTS.forEach((name) => {
      assert.equal(api[name].addCalls, 2, name);
      assert.equal(api[name].removeCalls, 1, name);
    });
  });

  it("drops every listener once removed with the last recording", () => {
    const { api, listeners } = setup();
    listeners.ensure(true);
    listeners.remove();
    EVENTS.forEach((name) => assert.equal(api[name].registrations.length, 0, name));
    listeners.ensure(false);
    assert.deepEqual(specs(api).onBeforeSendHeaders, [["requestHeaders"]]);
    assert.equal(listeners.extraHeaders, false);
  });

  it("handles each event once, whatever mix of recordings starts", () => {
    const { api, listeners, calls } = setup();
    listeners.ensure(false);
    listeners.ensure(true);
    listeners.ensure(true);
    listeners.ensure(false);
    EVENTS.forEach((name) => api[name].dispatch({ tabId: 1 }));
    EVENTS.forEach((name) => assert.equal(calls[name], 1, name));
  });

  it("options follow the flag", () => {
    assert.deepEqual(listenerOptions(false).onBeforeSendHeaders, ["requestHeaders"]);
    assert.deepEqual(listenerOptions(true).onBeforeSendHeaders, ["requestHeaders", "extraHeaders"]);
    assert.equal(listenerOptions(true).onBeforeRequest, undefined);
  });
});

describe("request body listener", () => {
  it("is scoped to the flagged recording's tab and asks for requestBody", () => {
    const api = fakeWebRequest();
    const seen: number[] = [];
    addRequestBodyListener(api as any, 7, (details) => seen.push(details.tabId));
    const [registration] = api.onBeforeRequest.registrations;
    assert.deepEqual(registration.filter, { urls: ["<all_urls>"], tabId: 7 });
    assert.deepEqual(registration.spec, ["requestBody"]);

    api.onBeforeRequest.dispatch({ tabId: 8 });
    api.onBeforeRequest.dispatch({ tabId: 7 });
    assert.deepEqual(seen, [7]);
  });

  it("is removed on stop, leaving the shared listeners and other recordings' body listeners", () => {
    const api = fakeWebRequest();
    const { handlers } = countingHandlers();
    const listeners = new RecorderListeners(() => api as any, handlers);
    listeners.ensure(true);
    const removeFirst = addRequestBodyListener(api as any, 7, () => {});
    addRequestBodyListener(api as any, 9, () => {});
    assert.equal(api.onBeforeRequest.registrations.length, 3);

    removeFirst();
    assert.deepEqual(
      api.onBeforeRequest.registrations.map((r) => r.filter.tabId),
      [undefined, 9]
    );
  });
});

// --- Base entries under a shared extraHeaders registration ---------------------------------------------

const BASE_REQUEST_HEADERS = [
  { name: "User-Agent", value: "UA" },
  { name: "Accept", value: "*/*" },
];
const HIDDEN_REQUEST_HEADERS = [
  { name: "Cookie", value: "sid=1" },
  { name: "Referer", value: "https://app.test/" },
  { name: "Accept-Language", value: "en" },
  { name: "Accept-Encoding", value: "gzip" },
  { name: "Origin", value: "https://app.test" },
];
const BASE_RESPONSE_HEADERS = [
  { name: "Content-Type", value: "text/css" },
  { name: "Content-Length", value: "12" },
];

const completed = (responseHeaders: { name: string; value: string }[]) =>
  ({
    requestId: "1",
    tabId: 7,
    frameId: 0,
    method: "GET",
    url: "https://app.test/a.css",
    type: "stylesheet",
    timeStamp: 1_000,
    statusCode: 200,
    statusLine: "HTTP/1.1 200 OK",
    responseHeaders,
    fromCache: false,
  } as any);

describe("base entries with extraHeaders registered", () => {
  const withHidden = (hideExtraHeaders: boolean) =>
    buildCompletedEntry(
      completed([...BASE_RESPONSE_HEADERS, { name: "Set-Cookie", value: "sid=2; HttpOnly" }]),
      { startTime: 900, requestHeaders: [...HIDDEN_REQUEST_HEADERS, ...BASE_REQUEST_HEADERS] },
      "id",
      hideExtraHeaders
    );
  const errorWith = (requestHeaders: { name: string; value: string }[], hideExtraHeaders: boolean) =>
    buildErrorEntry(
      { ...completed([]), error: "net::ERR_FAILED" },
      { startTime: 900, requestHeaders },
      "id",
      "net::ERR_FAILED",
      hideExtraHeaders
    );

  it("are identical to entries built without it: hidden headers never reach the base HAR", () => {
    const plain = buildCompletedEntry(
      completed(BASE_RESPONSE_HEADERS),
      { startTime: 900, requestHeaders: BASE_REQUEST_HEADERS },
      "id",
      true
    );
    assert.deepEqual(withHidden(true), plain);
    assert.deepEqual(
      errorWith([...BASE_REQUEST_HEADERS, ...HIDDEN_REQUEST_HEADERS], true),
      errorWith(BASE_REQUEST_HEADERS, true)
    );
  });

  it("keep every header where extraHeaders does not exist (Firefox), as before details", () => {
    const entry = withHidden(false);
    assert.deepEqual(
      entry.request.headers.map((h) => h.name),
      [...HIDDEN_REQUEST_HEADERS, ...BASE_REQUEST_HEADERS].map((h) => h.name)
    );
    assert.ok(entry.response.headers.some((h) => h.name === "Set-Cookie"));
    assert.deepEqual(
      errorWith(HIDDEN_REQUEST_HEADERS, false).request.headers.map((h) => h.name),
      HIDDEN_REQUEST_HEADERS.map((h) => h.name)
    );
  });

  it("the details of the same request keep the hidden headers, from the one shared array", () => {
    const observed = [...HIDDEN_REQUEST_HEADERS, ...BASE_REQUEST_HEADERS];
    const recorder = new ResponseDetailsRecorder(1, { deliver: () => {}, setTimer: () => 0, clearTimer: () => {} });
    const event = completed([...BASE_RESPONSE_HEADERS, { name: "Set-Cookie", value: "sid=2" }]);
    recorder.onBeforeRequest(event);
    recorder.onBeforeSendHeaders("1", observed);
    recorder.onCompleted(event);
    const base = buildCompletedEntry(event, { startTime: 900, requestHeaders: observed }, "id", true);
    const record = (recorder as any).records.get("1");
    assert.equal(record.current.headers, observed);

    const details = buildWebRequestDetails(base, record);
    assert.ok(details.request.headers.some((h) => h.name === "Cookie"));
    assert.deepEqual(details.request.cookies, [{ name: "sid", value: "1" }]);
    assert.ok(details.response.headers.some((h) => h.name === "Set-Cookie"));
    assert.ok(!base.request.headers.some((h) => h.name === "Cookie"));
    assert.ok(!base.response.headers.some((h) => h.name === "Set-Cookie"));
  });

  it("CORS preflights, visible only with extraHeaders, are recognised", () => {
    const preflight = [{ name: "Access-Control-Request-Method", value: "PUT" }];
    assert.equal(isCorsPreflight("OPTIONS", preflight), true);
    assert.equal(isCorsPreflight("options", [{ name: "access-control-request-method", value: "PUT" }]), true);
    assert.equal(isCorsPreflight("OPTIONS", []), false);
    assert.equal(isCorsPreflight("OPTIONS", undefined), false);
    assert.equal(isCorsPreflight("GET", preflight), false);
  });
});
