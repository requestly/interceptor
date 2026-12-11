import { fetchCallKey, fetchStartKey } from "./fetchStarts";
import { copyFromText, REQUEST_BODY_COPY_CAP, RequestBodyCopies, shouldCopyRequestBody } from "./requestBodyCopies";

// MAIN-world page script, injected between the web-sdk UMD and networkBodyRecorder only while a
// recording with response details is active. It copies the body of each non-GET/HEAD/POST XHR and
// fetch call as it is sent, without consuming it; networkBodyRecorder reads the copy when the SDK
// reports the call. Nothing here changes what the page sends or receives.

(() => {
  if (window.__rqRequestBodyCopies) return;
  const copies = new RequestBodyCopies(() => performance.now());
  window.__rqRequestBodyCopies = copies;

  const oversized = (size) => (size > REQUEST_BODY_COPY_CAP ? { size, truncated: true } : undefined);

  // A copy, a promise of one, or undefined when the body cannot be read without consuming it.
  const copyOf = (body) => {
    if (body === undefined || body === null) return copyFromText("");
    if (typeof body === "string") return copyFromText(body);
    if (body instanceof URLSearchParams) return copyFromText(body.toString());
    if (typeof ReadableStream !== "undefined" && body instanceof ReadableStream) return undefined;
    if (typeof Document !== "undefined" && body instanceof Document) {
      return copyFromText(new XMLSerializer().serializeToString(body));
    }
    if (body instanceof Blob) return oversized(body.size) || body.text().then(copyFromText);
    if (body instanceof ArrayBuffer || ArrayBuffer.isView(body)) {
      return oversized(body.byteLength) || new Response(body).text().then(copyFromText);
    }
    if (body instanceof FormData) {
      return oversized(formDataSize(body)) || new Response(body).text().then(copyFromText);
    }
    return undefined;
  };

  // A lower bound on the serialized size, so a large upload is never read just to be discarded.
  const formDataSize = (form) => {
    let size = 0;
    form.forEach((value, name) => {
      size += name.length + (typeof value === "string" ? value.length : value.size);
    });
    return size;
  };

  const copyOfRequest = (request) =>
    request
      .clone()
      .blob()
      .then((blob) => oversized(blob.size) || blob.text().then(copyFromText));

  const record = (key, read) => {
    if (copies.isClosed) return undefined;
    const slot = copies.begin(key);
    try {
      Promise.resolve(read()).then(slot.settle, () => slot.settle(undefined));
    } catch {
      slot.settle(undefined);
    }
    return slot;
  };

  const opened = new WeakMap();
  const xhrProto = XMLHttpRequest.prototype;
  const xhrOpen = xhrProto.open;
  const xhrSend = xhrProto.send;

  xhrProto.open = function (method, url) {
    try {
      opened.set(this, { method: String(method), url: new URL(String(url), document.baseURI).href });
    } catch {
      opened.delete(this);
    }
    return xhrOpen.apply(this, arguments);
  };

  xhrProto.send = function (body) {
    try {
      const call = opened.get(this);
      if (call && shouldCopyRequestBody(call.method)) {
        record(fetchStartKey(call.method, call.url), () => copyOf(body));
      }
    } catch {
      // Never let a copy break the page's request.
    }
    return xhrSend.apply(this, arguments);
  };

  const nextFetch = window.fetch;
  window.fetch = function (resource, init) {
    let slot;
    try {
      const isRequest = resource instanceof Request;
      const method = isRequest ? resource.method : (init && init.method) || "GET";
      if (shouldCopyRequestBody(method)) {
        const key = fetchCallKey(resource, init, document.baseURI);
        slot = record(key, () => (isRequest ? copyOfRequest(resource) : copyOf(init && init.body)));
      }
    } catch {
      slot = undefined;
    }
    const result = nextFetch.apply(this, arguments);
    if (!slot) return result;
    return result.then(undefined, (error) => {
      slot.drop();
      throw error;
    });
  };
})();
