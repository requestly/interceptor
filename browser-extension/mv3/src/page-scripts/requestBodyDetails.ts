import { utf8ByteLength } from "common/networkRecordingProtocol";

// The web-sdk's `requestBody` in the shape the service worker reads as `requestBodyDetails`. Sent
// only when START asked for response details, and only for methods whose body is not already in
// `requestData` (POST) or empty (GET, HEAD).

export interface SdkRequestBody {
  text?: string;
  size?: number;
  error?: string;
}

export interface RequestBodyDetails {
  text?: string;
  size: number;
  truncated?: boolean;
}

export const BUFFERED_BODY_CHARS_CAP = 16 * 1024 * 1024;

/**
 * Whether the SDK should read a request body. Live: only for a recording that asked for details.
 * Before START it is not known yet, so bodies are read for the buffer up to a total size; the buffer
 * ends at START, or when the READY handshake gives up on a tab that is not recorded.
 */
export const capturesRequestBody = (
  state: string,
  responseDetails: number | undefined,
  bufferedBodyChars: number
): boolean => {
  if (state === "live") return responseDetails >= 1;
  return state === "buffering" && bufferedBodyChars < BUFFERED_BODY_CHARS_CAP;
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
  if (body.error === "too_large")
    return typeof body.size === "number" ? { size: body.size, truncated: true } : undefined;
  if (body.error || typeof body.text !== "string") return undefined;
  return { text: body.text, size: typeof body.size === "number" ? body.size : utf8ByteLength(body.text) };
};
