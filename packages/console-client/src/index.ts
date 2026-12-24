export { CONSOLE_QUERY_DEFAULTS, createConsoleQueryClient } from "./query.ts";
export {
  createConsoleTRPCClient,
  createConsoleTRPCReact,
  trpcErrorCode,
  trpcErrorMessage,
  type ConsoleTRPCClientOptions,
} from "./trpc.ts";
export {
  consoleRouterLink,
  focusOnNavigate,
  lenient,
  moveFocus,
  searchText,
  zodSearch,
  type ConsoleLinkProps,
  type ConsoleRouterLinkOptions,
  type FocusTargets,
} from "./router.tsx";
export {
  RouterLink,
  routerHrefLink,
  useConsolePaletteNavigate,
  useRouteSearch,
  useSearchUpdate,
  type RouterLinkProps,
  type SearchPatch,
  type SearchUpdateOptions,
} from "./navigation.tsx";
export {
  HubFederatedSearchItemSchema,
  HubFederatedSearchResponseSchema,
  HubRailStatusEntrySchema,
  HubRailStatusResponseSchema,
  RAIL_STATUS_CACHE_KEY,
  RAIL_STATUS_CACHE_TTL_MS,
  createHubSearchFetcher,
  fetchHubFederatedSearch,
  fetchHubRailStatus,
  hubFederatedSearch,
  toRailStatusMap,
  type HubFederatedSearchItem,
  type HubFederatedSearchResponse,
  type HubFetch,
  type HubRailStatusEntry,
  type HubRailStatusMap,
  type HubRailStatusOptions,
  type HubSearchOptions,
  type NormalizedRailStatusEntry,
  type NormalizedRailStatusMap,
} from "./hub-search.ts";
export { useHubHiddenConsoles, useHubRailStatus } from "./rail-status-store.ts";
