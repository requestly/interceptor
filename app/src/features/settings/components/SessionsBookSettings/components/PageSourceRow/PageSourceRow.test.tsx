import { renderToStaticMarkup } from "react-dom/server";
import { describe, it, expect, vi } from "vitest";
import { RuleSourceKey, RuleSourceOperator } from "@requestly/shared/types/entities/rules";

import { PageSourceRow } from ".";
// These modules pull in browser-only SDKs at import time.
vi.mock("lib/design-system/components", () => ({ RQButton: (props: any) => <button {...props} /> }));
vi.mock("utils/Toast", () => ({ toast: {} }));

describe("PageSourceRow accessible name", () => {
  it("names the status switch after its source", () => {
    const source = {
      id: "1",
      key: RuleSourceKey.URL,
      operator: RuleSourceOperator.CONTAINS,
      value: "example.com",
      isActive: true,
    };
    const html = renderToStaticMarkup(
      <PageSourceRow
        source={source as any}
        disabled={false}
        openInCreateMode={false}
        handleSavePageSourceDetails={() => {}}
        handlePageSourceStatusToggle={() => {}}
        handleDeletePageSource={() => {}}
        getPageSourceLabel={(s) => `URL contains ${s.value}`}
      />
    );
    expect(html).toContain('aria-label="URL contains example.com status"');
  });
});
