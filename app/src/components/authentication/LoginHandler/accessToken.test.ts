import { describe, it, expect } from "vitest";

import { readAccessTokenFromUrl, urlWithoutAccessToken } from "./accessToken";

const ORIGIN = "https://app.requestly.io";
// Shaped like a Firebase custom token: three base64url parts joined by dots.
const TOKEN = "eyJhbGciOiJSUzI1NiJ9.eyJ1aWQiOiJicm93c2Vyc3RhY2stMSJ9.c2lnLV9fXw-_";

describe("readAccessTokenFromUrl", () => {
  it("reads the token from the fragment", () => {
    expect(readAccessTokenFromUrl("", `#accessToken=${TOKEN}`)).toBe(TOKEN);
    expect(readAccessTokenFromUrl("?isNewUser=true", `#accessToken=${TOKEN}`)).toBe(TOKEN);
  });

  it("reads the token from the query, as today's links carry it", () => {
    expect(readAccessTokenFromUrl(`?accessToken=${TOKEN}`, "")).toBe(TOKEN);
    expect(readAccessTokenFromUrl(`?accessToken=${TOKEN}&isNewUser=true`, "")).toBe(TOKEN);
  });

  it("prefers the fragment when both hold a token", () => {
    expect(readAccessTokenFromUrl("?accessToken=from-query", "#accessToken=from-fragment")).toBe("from-fragment");
  });

  it("falls back to the query when the fragment's token is empty", () => {
    expect(readAccessTokenFromUrl("?accessToken=from-query", "#accessToken=")).toBe("from-query");
  });

  it("returns null when there is no token", () => {
    expect(readAccessTokenFromUrl("", "")).toBeNull();
    expect(readAccessTokenFromUrl("?isNewUser=true", "#")).toBeNull();
    expect(readAccessTokenFromUrl("?redirectURL=%2Frules", "")).toBeNull();
  });

  it("finds no token in the legacy #sharedList and #edit links", () => {
    expect(readAccessTokenFromUrl("", "#sharedList/abc")).toBeNull();
    expect(readAccessTokenFromUrl("", "#edit/rule_1")).toBeNull();
  });

  it("reads back exactly what the login callback writes, today (query) and after the switch (fragment)", () => {
    for (const token of [TOKEN, "a+b/c=d&e f%"]) {
      // Today: redirectUrl.searchParams.set('accessToken', token)
      const today = new URL(`${ORIGIN}/login`);
      today.searchParams.set("accessToken", token);
      today.searchParams.set("isNewUser", "true");
      expect(readAccessTokenFromUrl(today.search, today.hash)).toBe(token);

      // After the switch: redirectUrl.hash = new URLSearchParams({ accessToken: token }).toString()
      const after = new URL(`${ORIGIN}/login`);
      after.searchParams.set("isNewUser", "true");
      after.hash = new URLSearchParams({ accessToken: token }).toString();
      expect(readAccessTokenFromUrl(after.search, after.hash)).toBe(token);
    }
  });
});

describe("urlWithoutAccessToken", () => {
  const cases: Array<[string, string | null]> = [
    [`${ORIGIN}/login?accessToken=${TOKEN}`, "/login"],
    [`${ORIGIN}/login?accessToken=${TOKEN}&isNewUser=true`, "/login?isNewUser=true"],
    [
      `${ORIGIN}/login?isNewUser=true&accessToken=${TOKEN}&redirectURL=%2Frules`,
      "/login?isNewUser=true&redirectURL=%2Frules",
    ],
    [`${ORIGIN}/login#accessToken=${TOKEN}`, "/login"],
    [`${ORIGIN}/login?isNewUser=true#accessToken=${TOKEN}`, "/login?isNewUser=true"],
    [`${ORIGIN}/login?accessToken=old&isNewUser=true#accessToken=${TOKEN}`, "/login?isNewUser=true"],
    [`${ORIGIN}/login#accessToken=${TOKEN}&other=1`, "/login#other=1"],
    [`${ORIGIN}/login?isNewUser=true`, null],
    [`${ORIGIN}/login`, null],
    [`${ORIGIN}/rules#sharedList/abc`, null],
  ];

  it.each(cases)("%s -> %s", (href, expected) => {
    expect(urlWithoutAccessToken(href)).toBe(expected);
  });

  it("never leaves the token in the result", () => {
    for (const [href] of cases) {
      expect(urlWithoutAccessToken(href) ?? "").not.toContain(TOKEN);
    }
  });

  it("leaves the query byte-for-byte as it was when the token is only in the fragment", () => {
    const search = "?isNewUser=true&redirectURL=%2Frules%3Fa%3Db%20c";
    expect(urlWithoutAccessToken(`${ORIGIN}/login${search}#accessToken=${TOKEN}`)).toBe(`/login${search}`);
  });

  it("keeps the path it was given", () => {
    expect(urlWithoutAccessToken(`${ORIGIN}/some/path?accessToken=${TOKEN}`)).toBe("/some/path");
  });
});
