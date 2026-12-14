import { utf8ByteLength } from "common/networkRecordingProtocol";

// The web-sdk's `requestBody` in the shape the service worker reads as `requestBodyDetails`. Sent
// only when START asked for response details, and only for methods whose body is not already in
// `requestData` (POST) or empty (GET, HEAD).

export interface SdkRequestBody {
  text?: string;
  encoding?: string;
  size?: number;
  contentType?: string;
  error?: string;
}

export interface RequestBodyDetails {
  text?: string;
  size: number;
  truncated?: boolean;
  binary?: boolean;
  contentType?: string;
}

export const BUFFERED_BODY_CHARS_CAP = 16 * 1024 * 1024;

/**
 * Whether the SDK should read a request body. Never for POST, whose body the SDK already gives as
 * `requestData`. Live: only for a recording that asked for details. Before START this tab cannot
 * know it is the recorded one, so bodies are read for the buffer, up to a total size, only while a
 * details recording is running (`detailsRecordingActive`, set by the script the service worker
 * registers then). The buffer ends at START, or when the READY handshake gives up on a tab that is
 * not recorded.
 */
export const capturesRequestBody = (
  method: string | undefined,
  state: string,
  responseDetails: number | undefined,
  bufferedBodyChars: number,
  detailsRecordingActive: boolean
): boolean => {
  if (String(method || "GET").toUpperCase() === "POST") return false;
  if (state === "live") return responseDetails >= 1;
  return state === "buffering" && detailsRecordingActive && bufferedBodyChars < BUFFERED_BODY_CHARS_CAP;
};

export const bodyChars = (capture: { requestBody?: SdkRequestBody }): number => capture.requestBody?.text?.length ?? 0;

const METHODS_WITHOUT_DETAILS_BODY = ["GET", "HEAD", "POST"];

export const requestBodyDetails = (
  responseDetails: number | undefined,
  method: string,
  body: SdkRequestBody | undefined
): RequestBodyDetails | undefined => {
  if (!(responseDetails >= 1) || !body) return undefined;
  if (METHODS_WITHOUT_DETAILS_BODY.includes(String(method || "GET").toUpperCase())) return undefined;
  if (body.error === "too_large") return { size: typeof body.size === "number" ? body.size : -1, truncated: true };
  if (body.error || typeof body.text !== "string") return undefined;
  const contentType = body.contentType ? { contentType: body.contentType } : {};
  if (body.encoding) {
    // not UTF-8 text: keep its size only, as for a binary webRequest body
    return typeof body.size === "number" ? { size: body.size, binary: true, ...contentType } : undefined;
  }
  return {
    text: body.text,
    size: typeof body.size === "number" ? body.size : utf8ByteLength(body.text),
    ...contentType,
  };
};
