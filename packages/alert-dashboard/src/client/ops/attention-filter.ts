import {
  useRouteSearch,
  useSearchUpdate,
  type SearchPatch,
} from "@shepherdjerred/console-client";

import { homeSearch, type AttentionFilter } from "#client/routes/search.ts";

/** The query parameter that carries the "Needs attention" filter. */
export const ATTENTION_PARAM = "show";

/** Home with the attention panel showing only what waits on Jerred. */
export const WAITING_PATH = `/?${ATTENTION_PARAM}=waiting`;

/** An absent or unrecognised value shows everything. */
export function parseAttentionFilter(
  search: Record<string, unknown>,
): AttentionFilter {
  return homeSearch(search).show ?? "all";
}

/**
 * The search change for a filter. "All" is the default, so it removes the
 * parameter and the plain Home URL stays canonical.
 */
export function attentionFilterPatch(filter: AttentionFilter): SearchPatch {
  return { [ATTENTION_PARAM]: filter === "all" ? undefined : filter };
}

/** The filter lives in the URL so the waiting view can be linked to. */
export function useAttentionFilter(): [
  AttentionFilter,
  (filter: AttentionFilter) => void,
] {
  const { show = "all" } = useRouteSearch(homeSearch);
  const update = useSearchUpdate();
  return [
    show,
    (next) => {
      update(attentionFilterPatch(next), { replace: true });
    },
  ];
}
