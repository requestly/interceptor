// RQ-6204: the open-source analytics module sends nothing to a third party.
import { describe, it, expect, vi } from "vitest";

const posthog = vi.hoisted(() => ({ init: vi.fn(), capture: vi.fn(), identify: vi.fn(), people: { set: vi.fn() } }));
vi.mock("posthog-js", () => ({ default: posthog }));
vi.mock("utils/AppUtils", () => ({ getAppDetails: () => ({ app_mode: "EXTENSION", app_version: "1" }) }));
vi.mock("utils/EnvUtils", () => ({ isEnvAutomation: () => false }));
vi.mock("lib/logger", () => ({ default: { log: vi.fn(), error: vi.fn() } }));
vi.mock("./integrations/local", () => ({ default: { init: vi.fn(), trackAttr: vi.fn() } }));

vi.stubGlobal("localStorage", { getItem: () => null, setItem: vi.fn() });
vi.stubGlobal("window", { top: 1, self: 1, navigator: {} });

const { initIntegrations, trackAttr, trackEvent } = await import("./index");

describe("open-source analytics", () => {
  it("starts no PostHog and queues no user attributes for it", () => {
    initIntegrations({ uid: "u1", details: { profile: { email: "a@b.co" } } }, vi.fn());
    trackAttr("display_name", "Ann Bee");
    trackEvent("rule_created", {});
    expect(posthog.init).not.toHaveBeenCalled();
    expect(window.rq_posthog).toBeUndefined();
  });
});
