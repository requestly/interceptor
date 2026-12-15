import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  bodylessPayload,
  chainItemDetails,
  chainRows,
  DetailsEntry,
  DISPLAY_LIMIT,
  formatBody,
  HIGHLIGHT_LIMIT,
  matchLabel,
  NO_BODY,
  NO_PAYLOAD,
  NOT_CAPTURED,
} from "../../../common/src/sidepanel/network-recording/detailsModel";
import type { RecordedDetailsV1, RedirectHop } from "common/networkRecordingProtocol";

const hop = (method: string, url: string, status: number, location: string): RedirectHop => ({
  request: {
    method,
    url,
    headers: [{ name: "Cookie", value: "sid=1" }],
    cookies: [{ name: "sid", value: "1" }],
    body:
      method === "POST"
        ? { state: "captured", mimeType: "application/json", size: 9 }
        : { state: "empty", mimeType: "", size: 0 },
  },
  response: {
    status,
    statusText: "Found",
    location,
    headers: [{ name: "Location", value: location }],
    cookies: [],
  },
  startedDateTime: "2026-12-09T00:00:00.000Z",
});

const details = (extra: Partial<RecordedDetailsV1> = {}): RecordedDetailsV1 => ({
  v: 1,
  source: "page",
  api: "fetch",
  paired: true,
  request: {
    method: "GET",
    url: "https://app.test/api/confirm?sess=9",
    headers: [{ name: "Cookie", value: "sid=1; sess=9" }],
    cookies: [
      { name: "sid", value: "1" },
      { name: "sess", value: "9" },
    ],
    body: { state: "empty", mimeType: "", size: 0 },
  },
  response: {
    headers: [{ name: "Set-Cookie", value: "a=1" }],
    cookies: [{ name: "a", value: "1" }],
    body: { state: "captured", mimeType: "application/json", size: 11 },
  },
  redirects: [],
  ...extra,
});

const entry = (extra: Partial<DetailsEntry> = {}): DetailsEntry => ({
  request: {
    method: "POST",
    url: "https://app.test/api/session",
    headers: [{ name: "content-type", value: "application/json" }],
    postData: { mimeType: "application/json", text: '{"u":"a"}' },
  },
  response: {
    status: 200,
    statusText: "OK",
    headers: [{ name: "content-type", value: "application/json" }],
    content: { mimeType: "application/json", text: '{"ok":true}' },
    redirectURL: "https://app.test/api/confirm?sess=9",
  },
  _resourceType: "xhr",
  _request_id: "r1",
  ...extra,
});

describe("chain rows", () => {
  it("a page capture's entry row is the first chain item, with that hop's status", () => {
    const rows = chainRows(
      entry({
        _details: details({
          redirects: [hop("POST", "https://app.test/api/session", 302, "https://app.test/api/confirm?sess=9")],
        }),
      })
    );
    assert.deepEqual(rows, [
      { index: 0, isEntryRow: true, method: "POST", url: "https://app.test/api/session", status: 302 },
      { index: 1, isEntryRow: false, method: "GET", url: "https://app.test/api/confirm?sess=9", status: 200 },
    ]);
  });

  it("a webRequest entry's entry row is the final item", () => {
    const rows = chainRows(
      entry({
        request: { method: "GET", url: "https://app.test/", headers: [] },
        _resourceType: "document",
        _details: details({
          source: "webRequest",
          request: { ...details().request, url: "https://app.test/" },
          redirects: [hop("GET", "http://app.test/", 301, "https://app.test/")],
        }),
      })
    );
    assert.deepEqual(
      rows.map((r) => [r.index, r.isEntryRow, r.status]),
      [
        [0, false, 301],
        [1, true, 200],
      ]
    );
  });

  it("no details, or omitted details: one entry row", () => {
    assert.equal(chainRows(entry()).length, 1);
    assert.equal(chainRows(entry({ _details: { v: 1, omitted: "budget" } })).length, 1);
  });
});

describe("chain item details", () => {
  const redirected = entry({
    _details: details({
      redirects: [hop("POST", "https://app.test/api/session", 302, "https://app.test/api/confirm?sess=9")],
    }),
  });

  it("a hop shows its own request, POST payload from postData, and a redirect link to the next item", () => {
    const item = chainItemDetails(redirected, 0);
    assert.equal(item.status, 302);
    assert.deepEqual(item.request.body, { kind: "text", raw: '{"u":"a"}', mimeType: "application/json" });
    assert.deepEqual(item.response.body, { kind: "message", message: NO_BODY });
    assert.deepEqual(item.response.redirectsTo, {
      index: 1,
      method: "GET",
      url: "https://app.test/api/confirm?sess=9",
    });
    assert.equal(item.response.cookies.length, 0);
  });

  it("a truncated chain: the last kept hop names its real Location target, which cannot be opened", () => {
    const cut = entry({
      _details: details({
        truncated: true,
        redirects: [
          hop("GET", "https://app.test/a", 302, "https://app.test/b"),
          hop("GET", "https://app.test/b", 302, "/c?x=1"),
        ],
      }),
    });
    assert.deepEqual(chainItemDetails(cut, 0).response.redirectsTo, {
      index: 1,
      method: "GET",
      url: "https://app.test/b",
    });
    assert.deepEqual(chainItemDetails(cut, 1).response.redirectsTo, { url: "https://app.test/c?x=1" });
    assert.equal(chainItemDetails(cut, 2).truncated, true);
    assert.equal(chainItemDetails(redirected, 0).truncated, false);
  });

  it("the final item: GET payload rule, query parameters, cookies and the response body", () => {
    const item = chainItemDetails(redirected, 1);
    assert.deepEqual(item.request.body, { kind: "message", message: bodylessPayload("GET") });
    assert.equal(bodylessPayload("GET"), "No payload. GET requests don't send one.");
    assert.deepEqual(item.request.query, [{ name: "sess", value: "9" }]);
    assert.equal(item.request.cookies.length, 2);
    assert.deepEqual(item.response.body, { kind: "text", raw: '{"ok":true}', mimeType: "application/json" });
  });

  it("hides cookies when not wire-complete, and for entries without details", () => {
    assert.equal(chainItemDetails(entry({ _details: details({ paired: false }) }), 0).response.cookies, null);
    assert.equal(chainItemDetails(entry(), 0).request.cookies, null);
  });

  it("body-state copy", () => {
    const states = ["too-large", "binary", "media", "not-captured"] as const;
    states.forEach((state) => {
      const d = details();
      d.response.body = { state, mimeType: "", size: -1 };
      assert.deepEqual(chainItemDetails(entry({ _details: d }), 0).response.body, {
        kind: "message",
        message: NOT_CAPTURED,
      });
    });
    const empty = details();
    empty.request = { ...empty.request, method: "DELETE" };
    assert.deepEqual(chainItemDetails(entry({ _details: empty }), 0).request.body, {
      kind: "message",
      message: NO_PAYLOAD,
    });
  });

  it("a captured non-POST body comes from _details", () => {
    const d = details();
    d.request = {
      ...d.request,
      method: "PUT",
      body: { state: "captured", mimeType: "application/json", size: 7, text: '{"a":1}' },
    };
    assert.deepEqual(chainItemDetails(entry({ _details: d }), 0).request.body, {
      kind: "text",
      raw: '{"a":1}',
      mimeType: "application/json",
    });
  });

  it("without details a non-POST HAR postData is not shown as the body", () => {
    const put = entry({
      request: { method: "PUT", url: "https://app.test/x?a=1", headers: [], postData: { text: '{"a":"1"}' } },
    });
    assert.deepEqual(chainItemDetails(put, 0).request.body, { kind: "message", message: NOT_CAPTURED });
  });
});

describe("body formatting", () => {
  it("pretty-prints JSON and falls back to raw text", () => {
    assert.deepEqual(formatBody('{"a":1}', "application/json"), { display: '{\n  "a": 1\n}', language: "json" });
    assert.deepEqual(formatBody("{not json", "application/json"), { display: "{not json", language: "text" });
    assert.equal(formatBody("<p>x</p>", "text/html").language, "html");
  });

  it("switches to plain text above 256 KB and cuts at 2 MB", () => {
    const mid = JSON.stringify({ a: "x".repeat(HIGHLIGHT_LIMIT) });
    assert.equal(formatBody(mid, "application/json").language, "text");
    const big = "y".repeat(DISPLAY_LIMIT + 10);
    const formatted = formatBody(big, "text/plain");
    assert.equal(formatted.display.length, DISPLAY_LIMIT);
    assert.equal(formatted.notice, "Showing the first 2 MB of 2.0 MB. Copy copies the full body.");
  });

  it("indents JSON as JSON.stringify does", () => {
    [
      '{"a":1,"b":[1,2,{"c":null}],"d":{},"e":[],"f":"x\\"y","g":true}',
      ' [ { "a" : [ ] , "b" : { } }, -1.5 , "" ] ',
      '{"nested":{"deeper":{"deepest":["a","b"]}}}',
      '"just a string"',
      "42",
    ].forEach((raw) =>
      assert.equal(formatBody(raw, "application/json").display, JSON.stringify(JSON.parse(raw), null, 2), raw)
    );
  });

  it("shows numbers and escapes as recorded", () => {
    assert.equal(
      formatBody('{"id":9007199254740993,"n":1.0,"s":"\\u00e9"}', "application/json").display,
      '{\n  "id": 9007199254740993,\n  "n": 1.0,\n  "s": "\\u00e9"\n}'
    );
  });

  it("applies the limits to the indented text, not the raw body", () => {
    const zeros = (n: number) => JSON.stringify(new Array(n).fill(0));
    const highlighted = formatBody(zeros(60_000), "application/json");
    assert.ok(highlighted.display.length > HIGHLIGHT_LIMIT);
    assert.equal(highlighted.language, "text");

    const raw = zeros(500_000);
    const shown = formatBody(raw, "application/json");
    assert.equal(shown.display, raw);
    assert.equal(shown.language, "text");
    assert.equal(shown.notice, undefined);
  });
});

describe("body search", () => {
  it("labels the match position and caps the total at 999+", () => {
    assert.equal(matchLabel(1, 2), "1 of 2");
    assert.equal(matchLabel(0, 0), "No matches");
    assert.equal(matchLabel(3, 1000), "3 of 999+");
    assert.equal(matchLabel(1000, 1000), "999+ of 999+");
    assert.equal(matchLabel(999, 1000), "999 of 999+");
  });
});
