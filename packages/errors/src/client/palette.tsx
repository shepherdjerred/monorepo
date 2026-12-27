import {
  ConsoleCommandPalette,
  createCommandPaletteStore,
  type FederatedSearchResult,
  type ThemeStore,
} from "@shepherdjerred/console-ui";
import { hubFederatedSearch } from "@shepherdjerred/console-client";
import { PLATFORM_SURFACES } from "@shepherdjerred/ops-model/tool-links.ts";
import { useRouter } from "@tanstack/react-router";
import { useCallback, useMemo } from "react";
import type { IssueListItem, ProjectSummary } from "#shared/contract.ts";
import {
  buildLoadedIssuesSection,
  buildStaticSections,
  type PaletteContext,
} from "./palette-model.ts";
import {
  themeStore as defaultThemeStore,
  useThemePreference,
} from "./theme.ts";
import { useTRPCClient } from "./trpc.ts";

export const PALETTE_LABEL = "Search and commands";

/** Whether the palette is open; creating it binds ⌘K and Ctrl+K. */
export const paletteStore = createCommandPaletteStore();

/** Issue matches load once at least this many characters are typed. */
const MIN_ISSUE_QUERY = 2;

export function ErrorsPalette({
  projects,
  issues = [],
  store = defaultThemeStore,
  onOpenShortcuts,
}: {
  readonly projects: readonly ProjectSummary[];
  readonly issues?: readonly IssueListItem[] | undefined;
  readonly store?: ThemeStore | undefined;
  readonly onOpenShortcuts?: (() => void) | undefined;
}): React.JSX.Element {
  const router = useRouter();
  const client = useTRPCClient();
  const preference = useThemePreference(store);

  const onNavigate = useCallback(
    (href: string): void => {
      if (href.startsWith("/")) {
        void router.navigate({ href });
      } else if ("location" in globalThis) {
        globalThis.location.assign(href);
      }
    },
    [router],
  );

  const context = useMemo<PaletteContext>(
    () => ({ navigate: onNavigate, theme: store }),
    [onNavigate, store],
  );

  const loadedIssueIds = useMemo(
    () => new Set(issues.map((issue) => issue.id)),
    [issues],
  );

  const localSections = useMemo(
    () =>
      [
        ...buildStaticSections(projects, preference, store).filter(
          (section) => section.heading !== "Consoles",
        ),
        ...buildLoadedIssuesSection(issues),
      ].map((section) => ({
        heading: section.heading,
        items: section.items.map((item) => ({
          id: item.id,
          label: item.label,
          icon: item.icon,
          ...(item.detail === undefined ? {} : { detail: item.detail }),
          ...(item.description === undefined
            ? {}
            : { description: item.description }),
          ...(item.keywords === undefined ? {} : { keywords: item.keywords }),
          ...(item.hint === undefined ? {} : { hint: item.hint }),
          ...(item.href === undefined ? {} : { href: item.href }),
          ...(item.stay === undefined ? {} : { stay: item.stay }),
          ...(item.checked === undefined ? {} : { checked: item.checked }),
          run: (ctx: PaletteContext | undefined) => {
            item.run?.(ctx ?? context);
          },
        })),
      })),
    [context, issues, projects, preference, store],
  );

  const fetchSearch = useCallback(
    async (
      query: string,
      signal: AbortSignal,
    ): Promise<readonly FederatedSearchResult[]> => {
      const trimmed = query.trim();
      const [issuesResult, hubResult] = await Promise.allSettled([
        client.issues.list.query(
          { q: trimmed, tab: "all", limit: 8 },
          { signal },
        ),
        hubFederatedSearch(trimmed, signal),
      ]);
      const localItems: FederatedSearchResult[] =
        issuesResult.status === "fulfilled"
          ? issuesResult.value.items
              .filter((issue) => !loadedIssueIds.has(issue.id))
              .map((issue) => ({
                id: `error-issue:${issue.id}`,
                category: "Matching issues",
                label:
                  issue.value.length > 0
                    ? `${issue.type}: ${issue.value}`
                    : issue.type,
                detail:
                  issue.identifier === undefined
                    ? issue.projectSlug
                    : `${issue.identifier} · ${issue.projectSlug}`,
                href: `/issues/${encodeURIComponent(issue.identifier ?? issue.id)}`,
                icon: "alert-octagon",
              }))
          : [];
      const hubItems: readonly FederatedSearchResult[] =
        hubResult.status === "fulfilled"
          ? hubResult.value.filter((item) => item.category !== "Errors")
          : [];
      if (
        issuesResult.status === "rejected" &&
        hubResult.status === "rejected"
      ) {
        throw issuesResult.reason;
      }
      return [...localItems, ...hubItems];
    },
    [client, loadedIssueIds],
  );

  return (
    <ConsoleCommandPalette<PaletteContext>
      store={paletteStore}
      currentAppId="errors"
      surfaces={PLATFORM_SURFACES}
      theme={store}
      context={context}
      localSections={localSections}
      fetchSearch={fetchSearch}
      {...(onOpenShortcuts === undefined ? {} : { onOpenShortcuts })}
      onNavigate={onNavigate}
      label={PALETTE_LABEL}
      placeholder="Jump to project, search issues, or switch consoles…"
      minQueryLength={MIN_ISSUE_QUERY}
    />
  );
}
