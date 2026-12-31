import { AJAXRequestDetails } from "./types";
import { forwardHeadersOnRedirect } from "./handleHeadersOnRedirect";
import { handleInitiatorDomainFunction } from "./handleInitiatorDomainFunction";
import rulesStorageService from "../../../rulesStorageService";
import { RuleType } from "common/types";
import { handleCSPError } from "./handleCSPError";
import { hasCodeRule } from "./codeRules";

class RequestProcessor {
  constructor() {}

  onBeforeAJAXRequest = async (tabId: number, requestDetails: AJAXRequestDetails): Promise<void> => {
    const enabledRules = await rulesStorageService.getEnabledRules();

    if (enabledRules.length === 0) {
      return;
    }

    const redirectReplaceRules = enabledRules.filter(
      (rule) => rule.ruleType === RuleType.REDIRECT || rule.ruleType === RuleType.REPLACE
    );
    const headerRules = enabledRules.filter((rule) => rule.ruleType === RuleType.HEADERS);

    await forwardHeadersOnRedirect(tabId, requestDetails, redirectReplaceRules);
    await handleInitiatorDomainFunction(tabId, requestDetails, headerRules);
  };

  onErrorOccurred = async (tabId: number, requestDetails: AJAXRequestDetails): Promise<void> => {
    const enabledRules = await rulesStorageService.getEnabledRules();

    // Only a Request or Response code rule can fail on a strict CSP. With no enabled code rule there is
    // no reason to remove a page's CSP, so a page message alone can't trigger it (RQ-3050).
    if (!hasCodeRule(enabledRules)) {
      return;
    }

    await handleCSPError(tabId, requestDetails);
  };
}

export const requestProcessor = new RequestProcessor();
