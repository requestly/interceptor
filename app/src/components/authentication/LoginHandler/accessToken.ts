// RQ-3841: the sign-in token the login callback hands to /login.
export const ACCESS_TOKEN_PARAM = "accessToken";

const fragmentParams = (hash: string) => new URLSearchParams(hash.startsWith("#") ? hash.slice(1) : hash);

/**
 * The token from the URL fragment (`#accessToken=…`), which browsers never send to a server or in a
 * Referer header; otherwise from the query (`?accessToken=…`), the form older links use.
 */
export const readAccessTokenFromUrl = (search: string, hash: string): string | null => {
  return fragmentParams(hash).get(ACCESS_TOKEN_PARAM) || new URLSearchParams(search).get(ACCESS_TOKEN_PARAM);
};

/**
 * The current path, query and fragment without the token, for `history.replaceState`, or `null` when
 * the URL holds no token. Every other parameter stays; the query is only rewritten when the token was in it.
 */
export const urlWithoutAccessToken = (href: string): string | null => {
  const url = new URL(href);
  const hashParams = fragmentParams(url.hash);
  const inHash = hashParams.has(ACCESS_TOKEN_PARAM);
  const inQuery = url.searchParams.has(ACCESS_TOKEN_PARAM);
  if (!inHash && !inQuery) {
    return null;
  }

  if (inQuery) {
    url.searchParams.delete(ACCESS_TOKEN_PARAM);
  }
  if (inHash) {
    hashParams.delete(ACCESS_TOKEN_PARAM);
    url.hash = hashParams.toString();
  }
  return url.pathname + url.search + url.hash;
};
