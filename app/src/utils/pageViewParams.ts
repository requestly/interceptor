// RQ-3841: query parameters that carry a credential, never sent with a page view.
const CREDENTIAL_PARAMS = ["accessToken"];

/** The page's query parameters for the `page_view` event, as before, minus any credential. */
export const pageViewParams = (searchParams: URLSearchParams): Record<string, string> => {
  const params: Record<string, string> = Object.fromEntries(searchParams);
  CREDENTIAL_PARAMS.forEach((key) => delete params[key]);
  return params;
};
