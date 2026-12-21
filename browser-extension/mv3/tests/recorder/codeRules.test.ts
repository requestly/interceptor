import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { Rule, RuleType } from "common/types";
import { hasCodeRule, isCodeRule } from "../../src/service-worker/services/requestProcessor/codeRules";

// RQ-3050: the service worker removes a page's CSP only when an enabled code rule exists.
const rule = (ruleType: RuleType, pairs: unknown[]): Rule => ({ id: "r", ruleType, pairs }) as unknown as Rule;

describe("isCodeRule", () => {
  it("is true for a Response rule with a code response", () => {
    assert.equal(isCodeRule(rule(RuleType.RESPONSE, [{ response: { type: "code", value: "x" } }])), true);
  });
  it("is true for a Request rule with a code request body", () => {
    assert.equal(isCodeRule(rule(RuleType.REQUEST, [{ request: { type: "code", value: "x" } }])), true);
  });
  it("is false for static Request and Response rules", () => {
    assert.equal(isCodeRule(rule(RuleType.RESPONSE, [{ response: { type: "static", value: "{}" } }])), false);
    assert.equal(isCodeRule(rule(RuleType.REQUEST, [{ request: { type: "static", value: "{}" } }])), false);
  });
  it("is false for other rule types, even with a code-like field", () => {
    assert.equal(isCodeRule(rule(RuleType.HEADERS, [{ response: { type: "code" } }])), false);
    assert.equal(isCodeRule(rule(RuleType.SCRIPT, [{ request: { type: "code" } }])), false);
  });
  it("checks the field that matches the rule type", () => {
    assert.equal(isCodeRule(rule(RuleType.REQUEST, [{ response: { type: "code" } }])), false);
  });
  it("is true when any pair is code", () => {
    const pairs = [{ response: { type: "static" } }, { response: { type: "code" } }];
    assert.equal(isCodeRule(rule(RuleType.RESPONSE, pairs)), true);
  });
  it("is false for missing or malformed pairs", () => {
    assert.equal(isCodeRule(rule(RuleType.RESPONSE, [])), false);
    assert.equal(isCodeRule(rule(RuleType.RESPONSE, [null, "x", { response: null }])), false);
    assert.equal(isCodeRule({ id: "r", ruleType: RuleType.RESPONSE } as unknown as Rule), false);
  });
});

describe("hasCodeRule", () => {
  it("is false with no rules or only non-code rules", () => {
    assert.equal(hasCodeRule([]), false);
    assert.equal(hasCodeRule([rule(RuleType.HEADERS, [{}]), rule(RuleType.REDIRECT, [{}])]), false);
  });
  it("is true when one enabled rule is a code rule", () => {
    const rules = [rule(RuleType.HEADERS, [{}]), rule(RuleType.RESPONSE, [{ response: { type: "code" } }])];
    assert.equal(hasCodeRule(rules), true);
  });
});
