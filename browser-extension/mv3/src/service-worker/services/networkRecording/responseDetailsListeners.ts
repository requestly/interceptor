import type { ResponseDetailsRecorder } from "./responseDetails";

// Response-details webRequest listeners, with `extraHeaders` so Cookie, Set-Cookie and the other
// headers Chrome hides by default are observed. Registered only while a recording that opted in is
// active, and they act only for that recording's tab. The recorder's own listeners stay as they are.

const OPTIONS = (chrome as any).webRequest?.OnBeforeSendHeadersOptions as Record<string, string> | undefined;

/** Chrome and Edge. Advertised in metadata and required to accept the START opt-in. */
export const extraHeadersAvailable = (): boolean => !!OPTIONS?.EXTRA_HEADERS;

type Lookup = (tabId: number) => ResponseDetailsRecorder | undefined;

let lookup: Lookup = () => undefined;

const onBeforeRequest = (details: chrome.webRequest.WebRequestBodyDetails) => {
  lookup(details.tabId)?.onBeforeRequest(details);
};

const onBeforeSendHeaders = (details: chrome.webRequest.WebRequestHeadersDetails) => {
  lookup(details.tabId)?.onBeforeSendHeaders(details.requestId, details.requestHeaders);
};

const onBeforeRedirect = (details: chrome.webRequest.WebRedirectionResponseDetails) => {
  lookup(details.tabId)?.onBeforeRedirect(details);
};

const onCompleted = (details: chrome.webRequest.WebResponseCacheDetails) => {
  lookup(details.tabId)?.onCompleted(details);
};

const onErrorOccurred = (details: chrome.webRequest.WebResponseErrorDetails) => {
  lookup(details.tabId)?.onErrorOccurred(details);
};

export const addResponseDetailsListeners = (recorderFor: Lookup) => {
  lookup = recorderFor;
  const filter = { urls: ["<all_urls>"] };
  const webRequest = chrome.webRequest;
  if (!webRequest.onBeforeRequest.hasListener(onBeforeRequest)) {
    webRequest.onBeforeRequest.addListener(onBeforeRequest, filter, ["requestBody"]);
  }
  if (!webRequest.onBeforeSendHeaders.hasListener(onBeforeSendHeaders)) {
    webRequest.onBeforeSendHeaders.addListener(onBeforeSendHeaders, filter, ["requestHeaders", "extraHeaders"]);
  }
  if (!webRequest.onBeforeRedirect.hasListener(onBeforeRedirect)) {
    webRequest.onBeforeRedirect.addListener(onBeforeRedirect, filter, ["responseHeaders", "extraHeaders"]);
  }
  if (!webRequest.onCompleted.hasListener(onCompleted)) {
    webRequest.onCompleted.addListener(onCompleted, filter, ["responseHeaders", "extraHeaders"]);
  }
  if (!webRequest.onErrorOccurred.hasListener(onErrorOccurred)) {
    webRequest.onErrorOccurred.addListener(onErrorOccurred, filter);
  }
};

export const removeResponseDetailsListeners = () => {
  const webRequest = chrome.webRequest;
  webRequest.onBeforeRequest.removeListener(onBeforeRequest);
  webRequest.onBeforeSendHeaders.removeListener(onBeforeSendHeaders);
  webRequest.onBeforeRedirect.removeListener(onBeforeRedirect);
  webRequest.onCompleted.removeListener(onCompleted);
  webRequest.onErrorOccurred.removeListener(onErrorOccurred);
  lookup = () => undefined;
};
