import { describe, expect, it } from "vitest";

import { withRulesSearchValue } from "./searchParams";

describe("withRulesSearchValue", () => {
  it("adds the search and keeps the active filter", () => {
    const params = withRulesSearchValue(new URLSearchParams("filter=active"), "redirect");

    expect(params.get("filter")).toBe("active");
    expect(params.get("search")).toBe("redirect");
  });

  it("removes the search param when the search is cleared", () => {
    const params = withRulesSearchValue(new URLSearchParams("filter=pinned&search=old"), "");

    expect(params.toString()).toBe("filter=pinned");
  });

  it("round-trips a search containing URL delimiters", () => {
    const search = "api?v=2 & #headers";
    const params = withRulesSearchValue(new URLSearchParams(), search);

    expect(new URLSearchParams(params.toString()).get("search")).toBe(search);
  });

  it("does not modify the params it is given", () => {
    const current = new URLSearchParams("filter=all");
    withRulesSearchValue(current, "redirect");

    expect(current.toString()).toBe("filter=all");
  });
});
