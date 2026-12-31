import { Rule, RuleType } from "common/types";

type CodeModification = { type?: unknown };

const isCode = (modification: unknown): boolean =>
  typeof modification === "object" && modification !== null && (modification as CodeModification).type === "code";

/**
 * A code rule is a Request rule with a code request body or a Response rule with a code response.
 * The page script runs these with `new Function`, which a strict page CSP blocks; only then does the
 * page ask the service worker to remove that page's CSP (RQ-3050).
 */
export const isCodeRule = (rule: Rule): boolean => {
  if (rule.ruleType !== RuleType.REQUEST && rule.ruleType !== RuleType.RESPONSE) {
    return false;
  }
  const field = rule.ruleType === RuleType.REQUEST ? "request" : "response";
  const pairs: unknown[] = Array.isArray(rule.pairs) ? rule.pairs : [];
  return pairs.some(
    (pair) => typeof pair === "object" && pair !== null && isCode((pair as Record<string, unknown>)[field])
  );
};

/** True when at least one enabled rule is a code rule, so a CSP removal can have a reason (RQ-3050). */
export const hasCodeRule = (rules: Rule[]): boolean => rules.some(isCodeRule);
