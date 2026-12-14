import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { capturesRequestBody, requestBodyDetails } from "../../src/page-scripts/requestBodyDetails";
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

  it("maps too_large to a truncated body with the SDK's size", () => {
    assert.deepEqual(requestBodyDetails(DETAILS, "PUT", { size: MB2 + 1, error: "too_large" }), {
      size: MB2 + 1,
      truncated: true,
    });
    assert.equal(requestBodyDetails(DETAILS, "PUT", { error: "too_large" }), undefined);
  });

  it("sends nothing for an unreadable body, so it reads as not captured", () => {
    assert.equal(requestBodyDetails(DETAILS, "PUT", { error: "unreadable" }), undefined);
    assert.equal(requestBodyDetails(DETAILS, "PUT", {}), undefined);
  });

  it("ignores GET and HEAD, and POST whose body is in requestData", () => {
    ["GET", "head", "POST", "post", undefined as unknown as string].forEach((method) =>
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
  });

  it("asks the SDK for bodies only after START with details", () => {
    assert.equal(capturesRequestBody("live", DETAILS), true);
    assert.equal(capturesRequestBody("buffering", DETAILS), false);
    assert.equal(capturesRequestBody("stopped", DETAILS), false);
    [undefined, 0].forEach((gate) => assert.equal(capturesRequestBody("live", gate), false, String(gate)));
  });

  it("counts UTF-8 bytes as TextEncoder does", () => {
    ["", "ascii", "zoë", "界", "😀 a", "\uD83D", "x\uDE00y", "é é"].forEach((text) =>
      assert.equal(utf8ByteLength(text), new TextEncoder().encode(text).length, JSON.stringify(text))
    );
  });
});
