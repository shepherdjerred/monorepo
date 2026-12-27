import {
  HeaderBar,
  ShortcutSheet,
  State,
  toast,
  ToastProvider,
  type ThemeStore,
} from "@shepherdjerred/console-ui";
import { Loaded } from "@shepherdjerred/loaded";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { z } from "zod";
import { RouterLink } from "@shepherdjerred/console-client";
import {
  IssueListResponseSchema,
  type IssueListItem,
} from "#shared/contract.ts";
import { ErrorsPalette } from "./palette.tsx";
import { ErrorsShell } from "./shell.tsx";
import { errorsShortcuts, shortcutRegistry } from "./shortcuts.ts";
import { useTRPC } from "./trpc.ts";

const CachedIssuePagesSchema = z.object({
  pages: z.array(IssueListResponseSchema),
});

const MAX_PALETTE_LOADED_ISSUES = 50;

function extractCachedIssues(
  cachedQueries: readonly (readonly [unknown, unknown])[],
): readonly IssueListItem[] {
  return cachedQueries.flatMap(([, data]) => {
    const parsed = CachedIssuePagesSchema.safeParse(data);
    return parsed.success
      ? parsed.data.pages.flatMap((page) => page.items)
      : [];
  });
}

function collectLoadedIssues(
  attentionIssues: readonly IssueListItem[],
  cachedQueries: readonly (readonly [unknown, unknown])[],
): readonly IssueListItem[] {
  const loadedById = new Map<string, IssueListItem>();
  for (const issue of [
    ...attentionIssues,
    ...extractCachedIssues(cachedQueries),
  ]) {
    if (loadedById.size >= MAX_PALETTE_LOADED_ISSUES) {
      break;
    }
    if (!loadedById.has(issue.id)) {
      loadedById.set(issue.id, issue);
    }
  }
  return [...loadedById.values()];
}

export function NotFoundPage(): React.JSX.Element {
  return (
    <main id="main">
      <title>Not found · Errors</title>
      <HeaderBar titleId="main-heading" title="Page not found" />
      <State kind="empty">
        This page does not exist.{" "}
        <RouterLink href="/">Return to Overview</RouterLink>.
      </State>
    </main>
  );
}

/** The frame every route renders in: palette, sidebar counts and projects. */
export function App({
  store,
  children,
}: {
  readonly store: ThemeStore;
  readonly children: ReactNode;
}): React.JSX.Element {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const [shortcutsOpen, setShortcutsOpen] = useState(false);

  const overviewQuery = useQuery(trpc.overview.get.queryOptions());
  const projectsQuery = useQuery(trpc.projects.list.queryOptions());

  const shortcutsRef = errorsShortcuts.useGlobal({
    onOpenShortcuts: () => {
      setShortcutsOpen((open) => !open);
    },
    onUndo: () => toast.undoLatest(),
  });

  const overview = Loaded.getOrElse(Loaded.fromQuery(overviewQuery), undefined);
  const projects =
    Loaded.getOrElse(Loaded.fromQuery(projectsQuery), undefined)?.items ??
    overview?.projects ??
    [];
  const loadedIssues = collectLoadedIssues(
    overview?.attentionIssues ?? [],
    queryClient.getQueriesData({ queryKey: trpc.issues.list.pathKey() }),
  );

  return (
    <ToastProvider>
      <span ref={shortcutsRef} hidden />
      <ErrorsPalette
        projects={projects}
        issues={loadedIssues}
        store={store}
        onOpenShortcuts={() => {
          setShortcutsOpen(true);
        }}
      />
      <ErrorsShell
        theme={store}
        projects={projects}
        totalUnresolved={overview?.totalUnresolved}
        totalRegressed={overview?.totalRegressed}
      >
        {children}
      </ErrorsShell>
      <ShortcutSheet
        registry={shortcutRegistry}
        open={shortcutsOpen}
        onOpenChange={setShortcutsOpen}
      />
    </ToastProvider>
  );
}
