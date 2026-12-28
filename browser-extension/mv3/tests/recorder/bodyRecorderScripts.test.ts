import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  BODY_RECORDER_SCRIPT_ID,
  BodyRecorderScripts,
} from "../../src/service-worker/services/networkRecording/bodyRecorderScripts";

const SDK = "libs/requestly-web-sdk.js";
const FLAG = "page-scripts/networkBodyRecorderDetails.ps.js";
const RECORDER = "page-scripts/networkBodyRecorder.ps.js";

// Each call yields to the event loop first, as chrome.scripting does, so overlapping callers interleave.
const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

const fakeScripting = () => {
  let registered: { id: string; js: string[] } | undefined;
  const calls: string[] = [];
  const api = {
    async getRegisteredContentScripts({ ids }: { ids: string[] }) {
      await tick();
      calls.push("get");
      return registered && ids.includes(registered.id) ? [{ ...registered }] : [];
    },
    async registerContentScripts(scripts: { id: string; js: string[] }[]) {
      await tick();
      await tick();
      calls.push("register");
      if (registered) throw new Error(`Duplicate script ID '${scripts[0].id}'`);
      registered = { id: scripts[0].id, js: scripts[0].js };
    },
    async updateContentScripts(scripts: { id: string; js: string[] }[]) {
      await tick();
      calls.push("update");
      if (!registered) throw new Error("Nonexistent script ID");
      registered = { ...registered, js: scripts[0].js };
    },
    async unregisterContentScripts() {
      await tick();
      calls.push("unregister");
      if (!registered) throw new Error("Nonexistent script ID");
      registered = undefined;
    },
  };
  return { api, calls, registered: () => registered };
};

const setup = () => {
  const scripting = fakeScripting();
  const state = { recordings: [] as { recordAjax: boolean; details: boolean }[] };
  const files = () => {
    const ajax = state.recordings.filter((r) => r.recordAjax);
    if (ajax.length === 0) return undefined;
    return [SDK, ...(ajax.some((r) => r.details) ? [FLAG] : []), RECORDER];
  };
  const scripts = new BodyRecorderScripts(() => scripting.api as any, files);
  return { scripting, state, scripts };
};

describe("body recorder scripts", () => {
  it("registers the files in order under one id", async () => {
    const { scripting, state, scripts } = setup();
    state.recordings.push({ recordAjax: true, details: false });
    await scripts.sync();
    assert.deepEqual(scripting.registered(), { id: BODY_RECORDER_SCRIPT_ID, js: [SDK, RECORDER] });
  });

  it("overlapping starts run one at a time, so the later details start still adds the flag", async () => {
    const { scripting, state, scripts } = setup();
    state.recordings.push({ recordAjax: true, details: false });
    const first = scripts.sync();
    await tick();
    state.recordings.push({ recordAjax: true, details: true });
    const second = scripts.sync();
    await Promise.all([first, second]);
    assert.deepEqual(scripting.registered()!.js, [SDK, FLAG, RECORDER]);
    assert.deepEqual(scripting.calls, ["get", "register", "get", "update"]);
  });

  it("each call reads the recordings when it runs", async () => {
    const { scripting, state, scripts } = setup();
    state.recordings.push({ recordAjax: true, details: true });
    const pending = scripts.sync();
    state.recordings.length = 0;
    state.recordings.push({ recordAjax: true, details: false });
    await pending;
    assert.deepEqual(scripting.registered()!.js, [SDK, RECORDER]);
  });

  it("drops the flag when the last details recording ends and others capture xhr/fetch", async () => {
    const { scripting, state, scripts } = setup();
    state.recordings.push({ recordAjax: true, details: true }, { recordAjax: true, details: false });
    await scripts.sync();
    state.recordings.shift();
    await scripts.sync();
    assert.deepEqual(scripting.registered()!.js, [SDK, RECORDER]);
  });

  it("unregisters when no remaining recording captures xhr/fetch", async () => {
    const { scripting, state, scripts } = setup();
    state.recordings.push({ recordAjax: true, details: true }, { recordAjax: false, details: false });
    await scripts.sync();
    state.recordings.shift();
    await scripts.sync();
    assert.equal(scripting.registered(), undefined);
  });

  it("never registers for recordings that all skip xhr/fetch", async () => {
    const { scripting, state, scripts } = setup();
    state.recordings.push({ recordAjax: false, details: false }, { recordAjax: false, details: true });
    await scripts.sync();
    assert.equal(scripting.registered(), undefined);
    assert.ok(!scripting.calls.includes("register"));
  });

  it("a failed step resolves and does not stop the next one", async () => {
    const { scripting, state, scripts } = setup();
    await scripts.unregister();
    state.recordings.push({ recordAjax: true, details: false });
    await scripts.sync();
    assert.deepEqual(scripting.registered()!.js, [SDK, RECORDER]);
  });
});
