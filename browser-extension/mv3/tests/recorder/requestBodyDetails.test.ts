import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  bodyChars,
  BUFFERED_BODY_CHARS_CAP,
  capturesRequestBody,
  requestBodyDetails,
} from "../../src/page-scripts/requestBodyDetails";
import { buildSdkEntry } from "../../src/service-worker/services/networkRecording/harBuilder";
import { pageRequestBody } from "../../src/service-worker/services/networkRecording/responseDetails";
import { utf8ByteLength } from "common/networkRecordingProtocol";

const DETAILS = 1;
const MB2 = 2 * 1024 * 1024;

describe("request body details from the web-sdk", () => {
  it("passes a captured body through with its size", () => {
    assert.deepEqual(requestBodyDetails(DETAILS, "PUT", { text: '{"name":"x"}', size: 12 }), {
      text: '{"name":"x"}',
      size: 12,
    });
    assert.deepEqual(requestBodyDetails(DETAILS, "delete", { text: "", size: 0 }), { text: "", size: 0 });
  });

  it("measures the size in UTF-8 bytes when the SDK leaves it out", () => {
    assert.deepEqual(requestBodyDetails(DETAILS, "PATCH", { text: "zoë" }), { text: "zoë", size: 4 });
  });

  it("maps too_large to a truncated body, with the SDK's size when it knows it", () => {
    assert.deepEqual(requestBodyDetails(DETAILS, "PUT", { size: MB2 + 1, error: "too_large" }), {
      size: MB2 + 1,
      truncated: true,
    });
    assert.deepEqual(requestBodyDetails(DETAILS, "PUT", { error: "too_large" }), { size: -1, truncated: true });
  });

  it("keeps only the size of a body the SDK gives as base64", () => {
    assert.deepEqual(requestBodyDetails(DETAILS, "PUT", { text: "AAEC/w==", encoding: "base64", size: 4 }), {
      size: 4,
      binary: true,
    });
  });

  it("passes the SDK's content type through", () => {
    assert.deepEqual(
      requestBodyDetails(DETAILS, "PUT", { text: "--b\r\n", size: 5, contentType: "multipart/form-data; boundary=b" }),
      { text: "--b\r\n", size: 5, contentType: "multipart/form-data; boundary=b" }
    );
  });

  it("sends nothing for an unreadable body, so it reads as not captured", () => {
    assert.equal(requestBodyDetails(DETAILS, "PUT", { error: "unreadable" }), undefined);
    assert.equal(requestBodyDetails(DETAILS, "PUT", {}), undefined);
  });

  it("ignores GET and HEAD, and POST whose body is in requestData", () => {
    ["GET", "head", "POST", "post", (undefined as unknown) as string].forEach((method) =>
      assert.equal(requestBodyDetails(DETAILS, method, { text: "a=1", size: 3 }), undefined, String(method))
    );
  });

  it("sends nothing unless START asked for details", () => {
    [undefined, 0, NaN].forEach((gate) =>
      assert.equal(requestBodyDetails(gate, "PUT", { text: "a=1", size: 3 }), undefined, String(gate))
    );
    assert.equal(requestBodyDetails(DETAILS, "PUT", undefined), undefined);
  });

  it("feeds the service worker the same body states the copier did", () => {
    const entry = buildSdkEntry({ api: "xmlhttprequest", method: "PUT", url: "https://app.test/x", status: 200 }, "e");
    const state = (body: Parameters<typeof requestBodyDetails>[2]) =>
      pageRequestBody(entry, requestBodyDetails(DETAILS, "PUT", body)).state;
    assert.equal(state({ text: '{"a":1}', size: 7 }), "captured");
    assert.equal(state({ text: "", size: 0 }), "empty");
    assert.equal(state({ size: MB2 + 1, error: "too_large" }), "too-large");
    assert.equal(state({ error: "unreadable" }), "not-captured");
    assert.equal(state({ text: "AAEC/w==", encoding: "base64", size: 4 }), "binary");
    assert.equal(state({ text: "a\u0001b", size: 3 }), "binary");
    assert.equal(state({ error: "too_large" }), "too-large");
  });

  it("uses the SDK's content type when the page set none", () => {
    const entry = buildSdkEntry({ api: "xmlhttprequest", method: "PUT", url: "https://app.test/x", status: 200 }, "e");
    const body = requestBodyDetails(DETAILS, "PUT", {
      text: "--b--",
      size: 5,
      contentType: "multipart/form-data; boundary=b",
    });
    assert.equal(pageRequestBody(entry, body).mimeType, "multipart/form-data; boundary=b");
    const typed = buildSdkEntry(
      {
        api: "fetch",
        method: "PUT",
        url: "https://app.test/x",
        status: 200,
        requestHeaders: { "content-type": "application/json" },
      },
      "e"
    );
    assert.equal(pageRequestBody(typed, body).mimeType, "application/json");
  });

  it("after START, asks the SDK for bodies only for a details recording", () => {
    assert.equal(capturesRequestBody("PUT", "live", DETAILS, 0, true), true);
    [undefined, 0].forEach((gate) =>
      assert.equal(capturesRequestBody("PUT", "live", gate, 0, true), false, String(gate))
    );
    assert.equal(capturesRequestBody("PUT", "stopped", DETAILS, 0, true), false);
  });

  it("never asks for a POST body, which the SDK already gives as requestData", () => {
    ["POST", "post"].forEach((method) => {
      assert.equal(capturesRequestBody(method, "live", DETAILS, 0, true), false, method);
      assert.equal(capturesRequestBody(method, "buffering", undefined, 0, true), false, method);
    });
  });

  it("before START, reads bodies for the buffer up to its cap, only while a details recording runs", () => {
    assert.equal(capturesRequestBody("PUT", "buffering", undefined, 0, true), true);
    assert.equal(capturesRequestBody("PUT", "buffering", undefined, BUFFERED_BODY_CHARS_CAP - 1, true), true);
    assert.equal(capturesRequestBody("PUT", "buffering", undefined, BUFFERED_BODY_CHARS_CAP, true), false);
    assert.equal(capturesRequestBody("PUT", "buffering", undefined, 0, false), false);
  });

  it("a buffered body is dropped at flush when START did not ask for details", () => {
    const buffered = { method: "PUT", requestBody: { text: "a=1", size: 3 } };
    assert.equal(bodyChars(buffered), 3);
    assert.equal(bodyChars({}), 0);
    assert.equal(requestBodyDetails(undefined, buffered.method, buffered.requestBody), undefined);
    assert.deepEqual(requestBodyDetails(DETAILS, buffered.method, buffered.requestBody), { text: "a=1", size: 3 });
  });

  it("counts UTF-8 bytes as TextEncoder does", () => {
    ["", "ascii", "zoë", "界", "😀 a", "\uD83D", "x\uDE00y", "é é"].forEach((text) =>
      assert.equal(utf8ByteLength(text), new TextEncoder().encode(text).length, JSON.stringify(text))
    );
  });
});
