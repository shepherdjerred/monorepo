/**
 * Must match CI_WORKSPACE_ROUTE_CONFIG_MAP in the homelab workspace route. The
 * `ci-ram-pool` publisher writes the pool's route state and GUID there.
 */
export const CI_WORKSPACE_ROUTE_CONFIG_MAP = "ci-workspace-route";
/** The publisher writes these only for an ONLINE pool with a fresh status. */
const POOL_ONLINE_STATES: ReadonlySet<string> = new Set([
  "ready",
  "full",
  "seeding",
]);

export type WorkspaceRoute = {
  state: string | undefined;
  poolGuid: string | undefined;
  publishedAt?: string | undefined;
  freeBytes?: string | undefined;
};

/** The live RAM pool's GUID, when the route says the pool is ONLINE. */
export function livePoolGuid(route: WorkspaceRoute): string | undefined {
  if (route.state === undefined || !POOL_ONLINE_STATES.has(route.state))
    return undefined;
  return route.poolGuid === "" ? undefined : route.poolGuid;
}
