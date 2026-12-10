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
  it.each([true, false])("names the control after its plan (new checkout: %s)", (newCheckout) => {
    expect(render("basic", newCheckout)).toContain('aria-label="Number of members for Basic plan"');
    expect(render("professional", newCheckout)).toContain('aria-label="Number of members for Professional plan"');
  });
});
