import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  originOf,
  sanitizeSharedState,
  sharedStateFor,
  withSharedState,
} from "../../src/service-worker/services/sharedState";

// RQ-3058 / RQ-3067 / RQ-6994: $sharedState from the page relay is untrusted.
describe("sanitizeSharedState", () => {
  it("keeps a plain object as a JSON copy", () => {
    const value = { count: 2, token: "abc", nested: { list: [1, "two", null] } };
    const result = sanitizeSharedState(value);
    assert.deepEqual(result, value);
    assert.notEqual(result, value);
  });

  it("drops __proto__, constructor and prototype keys at every depth", () => {
    const value = JSON.parse(
      '{"a":1,"__proto__":{"polluted":true},"constructor":{"prototype":{"polluted":true}},' +
        '"inner":{"prototype":{"x":1},"keep":true,"list":[{"__proto__":{"y":1},"z":2}]}}'
    );
    const result = sanitizeSharedState(value);
    assert.deepEqual(JSON.parse(JSON.stringify(result)), { a: 1, inner: { keep: true, list: [{ z: 2 }] } });
    assert.equal(({} as Record<string, unknown>).polluted, undefined);
    assert.equal(Object.getPrototypeOf(result), Object.prototype);
  });

  it("drops getters and functions, as JSON does", () => {
    let reads = 0;
    const value = {
      get secret() {
        reads += 1;
        return "read";
      },
      fn: () => 1,
    };
    const result = sanitizeSharedState(value);
    assert.deepEqual(result, { secret: "read" });
    assert.equal(Object.getOwnPropertyDescriptor(result, "secret")?.get, undefined);
    assert.equal(reads, 1);
  });

  it("returns undefined for a value that is not a plain object", () => {
    for (const value of [undefined, null, "text", 3, true, [1, 2], new Date(), new (class Thing {})()]) {
      assert.equal(sanitizeSharedState(value), undefined, String(value));
    }
  });

  it("returns undefined for an object that JSON cannot write", () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    assert.equal(sanitizeSharedState(cyclic), undefined);
    assert.equal(sanitizeSharedState({ big: BigInt(1) }), undefined);
  });
});

describe("originOf", () => {
  it("returns the origin of an http(s) URL", () => {
    assert.equal(originOf("https://bank.example:8443/path?q=1"), "https://bank.example:8443");
  });

  it("returns undefined for no URL, a bad URL or an opaque origin", () => {
    assert.equal(originOf(undefined), undefined);
    assert.equal(originOf("not a url"), undefined);
    assert.equal(originOf("data:text/html,hi"), undefined);
  });
});

describe("withSharedState and sharedStateFor", () => {
  const A = "https://a.example";
  const B = "https://b.example";

  it("gives a page back only the state its own origin saved", () => {
    const saved = withSharedState(undefined, A, { user: "a" });
    assert.deepEqual(sharedStateFor(saved, `${A}/next`), { user: "a" });
    assert.deepEqual(sharedStateFor(saved, `${B}/page`), {});
  });

  it("keeps one state per origin, so A -> B -> A gets A's state back", () => {
    let saved = withSharedState(undefined, A, { step: 1 });
    saved = withSharedState(saved, B, { other: true });
    assert.deepEqual(sharedStateFor(saved, `${A}/`), { step: 1 });
    assert.deepEqual(sharedStateFor(saved, `${B}/`), { other: true });
  });

  it("does not let a page overwrite another origin's state", () => {
    let saved = withSharedState(undefined, A, { token: "real" });
    saved = withSharedState(saved, B, { token: "planted" });
    assert.deepEqual(sharedStateFor(saved, `${A}/`), { token: "real" });
  });

  it("clears an origin's state when its page sends no object", () => {
    let saved = withSharedState(undefined, A, { x: 1 });
    saved = withSharedState(saved, A, undefined);
    assert.deepEqual(sharedStateFor(saved, `${A}/`), {});
  });

  it("changes nothing for a sender with no real origin", () => {
    const saved = withSharedState(undefined, A, { x: 1 });
    assert.deepEqual(withSharedState(saved, undefined, { y: 2 }), saved);
    assert.deepEqual(withSharedState(saved, "null", { y: 2 }), saved);
  });

  it("does not return inherited keys as an origin's state", () => {
    assert.deepEqual(sharedStateFor({}, "https://constructor.example/"), {});
    assert.deepEqual(sharedStateFor(undefined, `${A}/`), {});
    assert.deepEqual(sharedStateFor({ [A]: { x: 1 } }, undefined), {});
  });
});
