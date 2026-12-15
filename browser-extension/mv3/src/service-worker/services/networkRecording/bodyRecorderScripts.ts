// The body-recorder content script registration. The scripting API is passed in, so this module is
// free of chrome.*.

type ScriptingApi = Pick<
  typeof chrome.scripting,
  "getRegisteredContentScripts" | "registerContentScripts" | "updateContentScripts" | "unregisterContentScripts"
>;

export const BODY_RECORDER_SCRIPT_ID = "network-recording-body-recorder";

/**
 * Keeps the registration in step with `files()`: registered with those files in order, or
 * unregistered when it returns undefined. Calls run one at a time and `files()` is read when each
 * runs, so overlapping calls never race on the registration and the last one leaves the current state.
 */
export class BodyRecorderScripts {
  private queue: Promise<void> = Promise.resolve();

  constructor(private readonly scripting: () => ScriptingApi, private readonly files: () => string[] | undefined) {}

  sync(): Promise<void> {
    return this.enqueue(() => this.apply(this.files()));
  }

  unregister(): Promise<void> {
    return this.enqueue(() => this.apply(undefined));
  }

  private enqueue(task: () => Promise<void>): Promise<void> {
    // Best-effort: a failed step degrades body capture but the recording continues, and webRequest
    // still covers non-xhr/fetch.
    this.queue = this.queue.then(task).catch(() => {});
    return this.queue;
  }

  private async apply(js: string[] | undefined): Promise<void> {
    const scripting = this.scripting();
    if (!js) {
      await scripting.unregisterContentScripts({ ids: [BODY_RECORDER_SCRIPT_ID] });
      return;
    }
    const existing = await scripting.getRegisteredContentScripts({ ids: [BODY_RECORDER_SCRIPT_ID] });
    if (existing.length) {
      if ((existing[0].js || []).join("\n") !== js.join("\n")) {
        await scripting.updateContentScripts([{ id: BODY_RECORDER_SCRIPT_ID, js }]);
      }
      return;
    }
    // ONE registration with the files in order: the UMD MUST evaluate before the recorder reads the
    // global `Requestly`. Multiple files in a single RegisteredContentScript.js array run in array
    // order, in the same injection — so this guarantees Requestly is defined when the recorder runs.
    // (Two separate registrations did NOT guarantee cross-script order, which left `Requestly
    // present? false` and forced a late retry that missed early requests.)
    await scripting.registerContentScripts([
      {
        id: BODY_RECORDER_SCRIPT_ID,
        js,
        world: "MAIN",
        runAt: "document_start",
        matches: ["http://*/*", "https://*/*"],
        // No rehydration of recordings across SW restarts, so don't persist; cleaned up on SW init.
        persistAcrossSessions: false,
      },
    ]);
  }
}
