import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Select } from "antd";

// patches/rc-select+14.1.18.patch: a closed antd Select must say it is collapsed and must not point
// at its option list, which is not in the page until the Select opens (WCAG 4.1.2, Pricing audit rows).
const combobox = (props: React.ComponentProps<typeof Select>) =>
  renderToStaticMarkup(
    <Select aria-label="Members" options={[{ label: "1 member", value: 1 }]} value={1} {...props} />
  );

describe("antd Select combobox ARIA", () => {
  it("is collapsed and points at no list while closed", () => {
    const html = combobox({});
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain("aria-owns");
    expect(html).not.toContain("aria-controls");
    expect(html).not.toContain("aria-activedescendant");
  });

  it("points at its list while open", () => {
    const html = combobox({ open: true });
    expect(html).toContain('aria-expanded="true"');
    expect(html).toMatch(/aria-owns="[^"]+_list"/);
    expect(html).toMatch(/aria-controls="[^"]+_list"/);
  });
});
