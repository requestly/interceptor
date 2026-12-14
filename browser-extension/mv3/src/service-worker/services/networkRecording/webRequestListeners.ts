// The recorder's one set of webRequest listeners, and the per-recording request body listener of
// response-details recordings. The webRequest API is passed in, so this module is free of chrome.*.

type WebRequestApi = typeof chrome.webRequest;
type ExtraInfoSpec = string[] | undefined;

/** Chrome and Edge. Advertised in metadata and required to accept the START opt-in. */
export const extraHeadersAvailable = (): boolean =>
  !!(globalThis as any).chrome?.webRequest?.OnBeforeSendHeadersOptions?.EXTRA_HEADERS;

export interface RecorderHandlers {
  onBeforeRequest: (details: chrome.webRequest.WebRequestBodyDetails) => void;
  onBeforeRedirect: (details: chrome.webRequest.WebRedirectionResponseDetails) => void;
  onBeforeSendHeaders: (details: chrome.webRequest.WebRequestHeadersDetails) => void;
  onCompleted: (details: chrome.webRequest.WebResponseCacheDetails) => void;
  onErrorOccurred: (details: chrome.webRequest.WebResponseErrorDetails) => void;
}

type EventName = keyof RecorderHandlers;

const EVENTS: EventName[] = [
  "onBeforeRequest",
  "onBeforeRedirect",
  "onBeforeSendHeaders",
  "onCompleted",
  "onErrorOccurred",
];

const FILTER = { urls: ["<all_urls>"] };

export const listenerOptions = (extraHeaders: boolean): Record<EventName, ExtraInfoSpec> => {
  const extra = extraHeaders ? ["extraHeaders"] : [];
  return {
    onBeforeRequest: undefined,
    onBeforeRedirect: extraHeaders ? ["responseHeaders", ...extra] : undefined,
    onBeforeSendHeaders: ["requestHeaders", ...extra],
    onCompleted: ["responseHeaders", ...extra],
    onErrorOccurred: undefined,
  };
};

/**
 * `extraHeaders` is added when a response-details recording starts, by re-registering, and kept
 * until the listeners are removed with the last recording.
 */
export class RecorderListeners {
  private registered: { extraHeaders: boolean } | undefined;

  constructor(private readonly webRequest: () => WebRequestApi, private readonly handlers: RecorderHandlers) {}

  get extraHeaders(): boolean {
    return !!this.registered?.extraHeaders;
  }

  ensure(extraHeaders: boolean): void {
    if (this.registered && (this.registered.extraHeaders || !extraHeaders)) return;
    if (this.registered) this.remove();
    const webRequest = this.webRequest();
    const options = listenerOptions(extraHeaders);
    EVENTS.forEach((name) => {
      const event = webRequest[name] as any;
      const spec = options[name];
      if (spec) event.addListener(this.handlers[name], FILTER, spec);
      else event.addListener(this.handlers[name], FILTER);
    });
    this.registered = { extraHeaders };
  }

  remove(): void {
    const webRequest = this.webRequest();
    EVENTS.forEach((name) => (webRequest[name] as any).removeListener(this.handlers[name]));
    this.registered = undefined;
  }
}

/**
 * Request bodies for one response-details recording. Scoped to its tab, so upload bodies from other
 * tabs are never sent to the service worker. Returns the remover.
 */
export const addRequestBodyListener = (
  webRequest: WebRequestApi,
  tabId: number,
  onEvent: (details: chrome.webRequest.WebRequestBodyDetails) => void
): (() => void) => {
  const listener = (details: chrome.webRequest.WebRequestBodyDetails) => onEvent(details);
  webRequest.onBeforeRequest.addListener(listener, { urls: ["<all_urls>"], tabId }, ["requestBody"]);
  return () => webRequest.onBeforeRequest.removeListener(listener);
};
