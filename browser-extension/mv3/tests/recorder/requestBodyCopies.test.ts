import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  copyFromText,
  REQUEST_BODY_COPY_CAP,
  RequestBodyCopies,
  shouldCopyRequestBody,
} from "../../src/page-scripts/requestBodyCopies";
import { fetchCallKey, fetchStartKey } from "../../src/page-scripts/fetchStarts";
import { bodyRecorderScriptFiles } from "../../src/service-worker/services/networkRecording/responseDetails";
import { utf8ByteLength } from "common/networkRecordingProtocol";

const make = () => {
  let clock = 0;
  return {
    copies: new RequestBodyCopies(() => clock),
    at: (t: number) => {
      clock = t;
    },
  };
};

const K = fetchStartKey("PUT", "https://app.test/api/items/1");

describe("request body copies", () => {
  it("copies only methods other than GET, HEAD and POST", () => {
    assert.deepEqual(
      ["GET", "head", "POST", "PUT", "patch", "DELETE", (undefined as unknown) as string].map(shouldCopyRequestBody),
      [false, false, false, true, true, true, false]
    );
  });

  it("caps the copy at 2 MB and keeps the pre-cap size", () => {
    assert.deepEqual(copyFromText('{"a":1}'), { text: '{"a":1}', size: 7 });
    assert.deepEqual(copyFromText("x".repeat(REQUEST_BODY_COPY_CAP + 1)), {
      size: REQUEST_BODY_COPY_CAP + 1,
      truncated: true,
    });
  });

  it("measures the cap and the size in UTF-8 bytes", () => {
    assert.deepEqual(copyFromText("zoë"), { text: "zoë", size: 4 });
    const cjk = "界".repeat(Math.floor(REQUEST_BODY_COPY_CAP / 3) + 1);
    assert.ok(cjk.length < REQUEST_BODY_COPY_CAP);
    assert.deepEqual(copyFromText(cjk), { size: cjk.length * 3, truncated: true });
  });

  it("counts UTF-8 bytes as TextEncoder does", () => {
    ["", "ascii", "zoë", "界", "😀 a", "\uD83D", "x\uDE00y", "é é"].forEach((text) =>
      assert.equal(utf8ByteLength(text), new TextEncoder().encode(text).length, JSON.stringify(text))
    );
  });

  it("gives a lone call's copy to its report, once", () => {
    const { copies } = make();
    copies.begin(K).settle(copyFromText('{"name":"x"}'));
    assert.deepEqual(copies.take(K), { text: '{"name":"x"}', size: 12 });
    assert.equal(copies.take(K), undefined);
    assert.equal(copies.size, 0);
  });

  it("joins a relative fetch URL to the SDK's absolute report, without the hash", () => {
    const { copies } = make();
    const callKey = fetchCallKey("/api/items/1#x", { method: "put" }, "https://app.test/page");
    copies.begin(callKey).settle(copyFromText("a"));
    assert.deepEqual(copies.take(fetchStartKey("PUT", "https://app.test/api/items/1")), { text: "a", size: 1 });
  });

  it("answers nothing for a call whose body is still being read", () => {
    const { copies } = make();
    const slot = copies.begin(K);
    assert.equal(copies.take(K), undefined);
    slot.settle(copyFromText("late"));
    assert.equal(copies.size, 0);
  });

  it("answers nothing for either call when two in flight on one key carry different bodies", () => {
    const { copies } = make();
    copies.begin(K).settle(copyFromText("one"));
    copies.begin(K).settle(copyFromText("two"));
    assert.equal(copies.take(K), undefined);
    assert.equal(copies.take(K), undefined);
    assert.equal(copies.size, 0);
  });

  it("answers again for a later call once the ambiguous ones are reported", () => {
    const { copies } = make();
    copies.begin(K).settle(copyFromText("one"));
    copies.begin(K).settle(copyFromText("two"));
    copies.take(K);
    copies.take(K);
    copies.begin(K).settle(copyFromText("three"));
    assert.deepEqual(copies.take(K), { text: "three", size: 5 });
  });

  it("answers for two calls on one key that carry the same body", () => {
    const { copies } = make();
    copies.begin(K).settle(copyFromText("same"));
    copies.begin(K).settle(copyFromText("same"));
    assert.deepEqual(copies.take(K), { text: "same", size: 4 });
    assert.deepEqual(copies.take(K), { text: "same", size: 4 });
  });

  it("forgets a dropped call (a rejected fetch)", () => {
    const { copies } = make();
    const slot = copies.begin(K);
    slot.settle(copyFromText("gone"));
    slot.drop();
    assert.equal(copies.take(K), undefined);
  });

  it("prunes calls nobody reported after 60 s, and keeps at most 32", () => {
    const { copies, at } = make();
    copies.begin(K).settle(copyFromText("old"));
    at(60_001);
    copies.begin(fetchStartKey("PUT", "https://app.test/other")).settle(copyFromText("new"));
    assert.equal(copies.take(K), undefined);
    for (let i = 0; i < 40; i += 1) copies.begin(fetchStartKey("PUT", `https://app.test/${i}`));
    assert.equal(copies.size, 32);
  });

  it("keeps nothing once closed", () => {
    const { copies } = make();
    copies.begin(K).settle(copyFromText("before"));
    assert.equal(copies.isClosed, false);
    copies.close();
    assert.equal(copies.isClosed, true);
    assert.equal(copies.size, 0);
    copies.begin(K).settle(copyFromText("after"));
    assert.equal(copies.size, 0);
    assert.equal(copies.take(K), undefined);
  });

  it("stops keeping text past 16 MB in flight", () => {
    const { copies } = make();
    for (let i = 0; i < 8; i += 1) {
      copies
        .begin(fetchStartKey("PUT", `https://app.test/${i}`))
        .settle(copyFromText("x".repeat(REQUEST_BODY_COPY_CAP)));
    }
    copies.begin(K).settle(copyFromText("over"));
    assert.equal(copies.take(K), undefined);
    assert.equal(copies.take(fetchStartKey("PUT", "https://app.test/0"))?.size, REQUEST_BODY_COPY_CAP);
  });
});

describe("body recorder registration", () => {
  const TODAY = ["libs/requestly-web-sdk.js", "page-scripts/networkBodyRecorder.ps.js"];
  const WITH_COPIER = [
    "libs/requestly-web-sdk.js",
    "page-scripts/requestBodyCapture.ps.js",
    "page-scripts/networkBodyRecorder.ps.js",
  ];
  const unflagged = { config: {} };
  const flagged = { details: {}, config: {} };

  it("is today's registration with only unflagged recordings", () => {
    assert.deepEqual(bodyRecorderScriptFiles([]), TODAY);
    assert.deepEqual(bodyRecorderScriptFiles([unflagged, { config: { recordAjax: true } }]), TODAY);
  });

  it("adds the copier between the SDK and the recorder from the first flagged start to the last flagged stop", () => {
    const active = new Map<number, { details?: unknown; config: { recordAjax?: boolean } }>([[1, unflagged]]);
    active.set(2, flagged);
    assert.deepEqual(bodyRecorderScriptFiles(active.values()), WITH_COPIER);
    active.set(3, flagged);
    active.delete(2);
    assert.deepEqual(bodyRecorderScriptFiles(active.values()), WITH_COPIER);
    active.delete(3);
    assert.deepEqual(bodyRecorderScriptFiles(active.values()), TODAY);
  });

  it("leaves the copier out for a flagged recording that does not record ajax", () => {
    assert.deepEqual(bodyRecorderScriptFiles([unflagged, { details: {}, config: { recordAjax: false } }]), TODAY);
  });
});
