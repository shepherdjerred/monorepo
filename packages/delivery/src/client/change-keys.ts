import type { QueryKey } from "@tanstack/react-query";
import type { ChangeDomain, ChangeEvent } from "#shared/hub/change-contract.ts";

/**
 * The query-key prefix of every query under one tRPC router path, as
 * `@trpc/tanstack-react-query` writes it (`trpc.<path>.pathKey()`):
 * `[["environment"]]` matches `environment.detail`, `environment.selection`
 * and the rest. A plain function so the change mapping stays free of the
 * client instance; `change-keys.test.ts` holds it to `pathKey()`.
 */
export function pathKey(...path: string[]): QueryKey {
  return [path];
}

const RELEASE: QueryKey[] = [
  pathKey("commits"),
  pathKey("deployments"),
  pathKey("approvals"),
  pathKey("environment"),
  pathKey("service"),
  pathKey("trace"),
  pathKey("overview"),
  pathKey("integration", "runtime"),
];
const CATALOG: QueryKey[] = [
  pathKey("commits"),
  pathKey("service"),
  pathKey("trace"),
  pathKey("builds"),
  pathKey("environment"),
  pathKey("overview"),
  pathKey("versions"),
];
const INTENT: QueryKey[] = [
  pathKey("deployment"),
  pathKey("environment"),
  pathKey("overview"),
  pathKey("recoveryIntent"),
];

const BY_DOMAIN: Record<ChangeDomain, (change: ChangeEvent) => QueryKey[]> = {
  // Every cached deployment detail, not only the changed one: a detail
  // reads what newer requests for its environment are doing (`newerRequest`,
  // `acceptedRelease`), so a settled or canceled request refreshes the older
  // deployment's page too. The change names no environment to narrow it by;
  // only the open detail refetches, the rest refetch when next opened.
  deployment: () => [
    pathKey("deployment"),
    pathKey("recoveryIntent"),
    ...RELEASE,
  ],
  build: () => CATALOG,
  versionSet: () => CATALOG,
  artifact: () => CATALOG,
  environment: () => [
    pathKey("commits"),
    pathKey("environment"),
    pathKey("service"),
    pathKey("overview"),
  ],
  pipeline: () => [
    pathKey("environment"),
    pathKey("service"),
    pathKey("overview"),
  ],
  worker: () => [pathKey("workers"), ...INTENT],
  platform: () => [
    ...INTENT,
    pathKey("approvals"),
    pathKey("commits"),
    pathKey("service"),
  ],
  content: () => INTENT,
  minecraft: () => INTENT,
  forum: () => INTENT,
  control_plane: () => INTENT,
  trmnl: () => INTENT,
  snapshot: () => [],
  catalog: () => [
    pathKey("environment"),
    pathKey("service"),
    pathKey("overview"),
  ],
  monitor: (change) => [
    [["deployment", "detail"], { input: { id: change.entityId } }],
    ...INTENT,
  ],
};

/**
 * The overview grid's key. It sits under `hub`, the prefix every change
 * invalidates, so the grid refreshes whenever the pipelines read does: any
 * change can move a status, a count or an attention item on either.
 */
export const GRID_KEY = [["hub", "grid"], { type: "query" }] as const;

/** Query-key prefixes a committed change can make stale. */
export function keysForChange(change: ChangeEvent): QueryKey[] {
  return [
    pathKey("hub"),
    pathKey("activity"),
    ...BY_DOMAIN[change.domain](change),
  ];
}
