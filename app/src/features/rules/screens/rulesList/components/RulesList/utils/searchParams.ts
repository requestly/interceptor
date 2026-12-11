export const RULES_SEARCH_PARAM = "search";

/** Returns a copy of `params` with the rules search set, or removed when empty. Other params are kept. */
export const withRulesSearchValue = (params: URLSearchParams, searchValue: string): URLSearchParams => {
  const nextParams = new URLSearchParams(params);
  if (searchValue) {
    nextParams.set(RULES_SEARCH_PARAM, searchValue);
  } else {
    nextParams.delete(RULES_SEARCH_PARAM);
  }
  return nextParams;
};
