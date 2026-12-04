import {
  useRouteSearch,
  useSearchUpdate,
} from "@shepherdjerred/console-client";

import { rangeSearch } from "#client/routes/search.ts";
import type { SeriesRange } from "#shared/ops-schema";

/** The chart range lives in the URL (`?range=`) so a view can be bookmarked. */
export function useRange(
  fallback: SeriesRange,
): [SeriesRange, (range: SeriesRange) => void] {
  const { range } = useRouteSearch(rangeSearch);
  const update = useSearchUpdate();
  return [
    range ?? fallback,
    (next) => {
      update({ range: next }, { replace: true });
    },
  ];
}
