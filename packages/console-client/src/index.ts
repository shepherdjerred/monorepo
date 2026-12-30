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
export {
  EntityChip,
  type ConsoleAppId,
  type EntityChipProps,
} from "./entity-chip.tsx";
export { RichText, type RichTextProps } from "./rich-text.tsx";
export {
  EntityPicker,
  type EntityOption,
  type EntityPickerProps,
  type EntitySearchFn,
} from "./entity-picker.tsx";
export {
  MentionTextarea,
  applyMentionSelection,
  findActiveMention,
  type ActiveMention,
  type MentionTextareaProps,
} from "./mention-textarea.tsx";
export {
  ConsoleErrorBoundary,
  ConsoleErrorFallback,
  ConsoleRouteError,
  formatConsoleError,
  type ConsoleErrorBoundaryProps,
  type ConsoleErrorFallbackProps,
} from "./error-boundary.tsx";
export {
  MentionedInSection,
  RemoteMentionedInSection,
  type MentionedInData,
  type MentionedInItem,
  type MentionedInSectionProps,
  type MentionedInSource,
} from "./mentioned-in.tsx";
