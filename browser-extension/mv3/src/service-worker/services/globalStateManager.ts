import { PUBLIC_NAMESPACE } from "common/constants";
import { TAB_SERVICE_DATA, tabService } from "./tabService";
import { SharedStateByOrigin, sharedStateFor, withSharedState } from "./sharedState";

declare const window: {
  [key: string]: any;
};

class GlobalStateManager {
  // private variables: Record<string, any>;

  /**
   * `documentId` is the document that committed `url`. Targeting it, not frame 0, keeps the state
   * out of a later document if the tab navigates again before this runs (RQ-3058). Browsers that
   * give no documentId fall back to frame 0.
   */
  private cacheSharedStateOnPage(tabId: number, url: string, documentId?: string) {
    // Only state that a page of this origin saved (RQ-3058, RQ-6994).
    const sharedState = sharedStateFor(tabService.getData(tabId, TAB_SERVICE_DATA.SHARED_STATE), url);

    chrome.scripting.executeScript({
      target: documentId ? { tabId, documentIds: [documentId] } : { tabId, frameIds: [0] },
      func: (sharedState: Record<string, unknown>, PUBLIC_NAMESPACE: string) => {
        window[PUBLIC_NAMESPACE] = window[PUBLIC_NAMESPACE] || {};
        window[PUBLIC_NAMESPACE].sharedState = sharedState;
      },
      args: [sharedState, PUBLIC_NAMESPACE],
      injectImmediately: true,
      world: "MAIN",
    });
  }

  constructor() {
    // this.variables = {};
  }

  /** `origin` is the sender's origin from the browser, never a value from the message. */
  updateSharedStateInStorage(tabId: number, origin: string | undefined, sharedState: unknown) {
    const saved: SharedStateByOrigin | undefined = tabService.getData(tabId, TAB_SERVICE_DATA.SHARED_STATE);
    tabService.setData(tabId, TAB_SERVICE_DATA.SHARED_STATE, withSharedState(saved, origin, sharedState));
  }

  // For future use - global state variables
  // setVariables(newVariables: Record<string, any>) {
  //   this.variables = newVariables;
  // }

  // getVariable(key: string) {
  //   return this.variables[key];
  // }

  // getVariables() {
  //   return this.variables;
  // }

  initSharedStateCaching(tabId: number, url: string, documentId?: string) {
    this.cacheSharedStateOnPage(tabId, url, documentId);
  }
}

export const globalStateManager = new GlobalStateManager();
