import { describe, it, expect } from "vitest";

import { pageViewParams } from "./pageViewParams";

describe("pageViewParams", () => {
  it("leaves out accessToken and keeps every other parameter", () => {
    const params = new URLSearchParams("accessToken=secret&isNewUser=true&source=desktop_app");
    expect(pageViewParams(params)).toEqual({ isNewUser: "true", source: "desktop_app" });
  });

  it("matches what was sent before when there is no token", () => {
    const params = new URLSearchParams("isNewUser=true&redirectURL=%2Frules&tab=1&tab=2");
    expect(pageViewParams(params)).toEqual(Object.fromEntries(params));
  });

  it("returns an empty object for no parameters", () => {
    expect(pageViewParams(new URLSearchParams(""))).toEqual({});
  });

  it("does not change the parameters it was given", () => {
    const params = new URLSearchParams("accessToken=secret&isNewUser=true");
    pageViewParams(params);
    expect(params.get("accessToken")).toBe("secret");
  });
});
