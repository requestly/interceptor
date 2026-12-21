import { renderToStaticMarkup } from "react-dom/server";
import { describe, it, expect, vi } from "vitest";

import { PlanQuantitySelector } from "./PlanQuantitySelector";

// The real constants and formatting modules pull in browser-only globals at import time.
vi.mock("features/pricing/constants/pricing", () => ({
  PRICING: { PLAN_NAMES: { FREE: "free", LITE: "lite", BASIC: "basic", PROFESSIONAL: "professional" } },
}));
vi.mock("utils/FormattingHelper", () => ({ getPrettyPlanName: (planName: string) => planName }));
vi.mock("react-redux", () => ({
  useSelector: () => ({ loggedIn: true, details: { planDetails: { status: "trialing" } } }),
}));
vi.mock("store/slices/global/user/selectors", () => ({ getUserAuthDetails: () => null }));
vi.mock("utils/PremiumUtils", () => ({ isPremiumUser: () => false }));

const render = (columnPlanName: string, isNewCheckoutFlowEnabled: boolean) =>
  renderToStaticMarkup(
    <PlanQuantitySelector
      currentSeats={1}
      currentPlanName=""
      columnPlanName={columnPlanName}
      quantity={1}
      isNewCheckoutFlowEnabled={isNewCheckoutFlowEnabled}
      handleQuantityChange={() => {}}
    />
  );

describe("PlanQuantitySelector accessible name", () => {
  it.each(["basic", "professional"])("new checkout: a <label> names the Select input only (%s)", (plan) => {
    const html = render(plan, true);
    const name = `Number of members for ${plan[0].toUpperCase()}${plan.slice(1)} plan`;
    const labelFor = html.match(new RegExp(`<label for="([^"]+)"[^>]*>${name}</label>`))?.[1];
    expect(labelFor).toBeTruthy();
    expect(html).toMatch(new RegExp(`<input[^>]* id="${labelFor}"`));
    expect(html).not.toContain('aria-label="Number of members');
  });

  it("old checkout: the InputNumber keeps its aria-label", () => {
    expect(render("basic", false)).toContain('aria-label="Number of members for Basic plan"');
    expect(render("professional", false)).toContain('aria-label="Number of members for Professional plan"');
  });
});
