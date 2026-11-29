import type { FacetByKey, FacetKey } from "@shepherdjerred/ops-model/facets.ts";
import { Loaded } from "@shepherdjerred/loaded";
import { useQuery } from "@tanstack/react-query";

import { facetQuery } from "#client/ops/ops-api.ts";
import { StaleNotice } from "#client/stale-notice.tsx";

export function useOptionalFacet<K extends FacetKey>(
  key: K,
  enabled = true,
): Loaded<FacetByKey[K] | null> {
  const query = useQuery({ ...facetQuery(key), enabled });
  return enabled
    ? Loaded.map(Loaded.fromQuery(query), (result) => result.data ?? null)
    : Loaded.idle();
}

export function FacetStatus({
  state,
  label,
}: {
  readonly state: Loaded<unknown>;
  readonly label: string;
}): React.JSX.Element | null {
  if (state.status === "error")
    return <p role="alert">{label} is unavailable.</p>;
  if (state.status === "degraded") {
    return <StaleNotice errors={state.errors} label={label} />;
  }
  return null;
}
