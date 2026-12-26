import { useCallback, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import {
  Banner,
  FigureStrip,
  ShortcutSheet,
  toast,
  type ThemeStore,
} from "@shepherdjerred/console-ui";
import { Loaded } from "@shepherdjerred/loaded";
import type { LinkItem } from "#shared/contract.ts";
import {
  computeKindCounts,
  matchesSearchAndKind,
} from "./directory-filters.ts";
import { DirectoryHeader } from "./directory-header.tsx";
import { ShortcutsSection, type KindFilter } from "./directory-sections.tsx";
import {
  DeleteConfirmDialog,
  LinkFormDialog,
  MissingSlugBanner,
  type FormMode,
  type LinkFormRequest,
} from "./link-dialogs.tsx";
import { LinksSection, summaryFigures } from "./links-card.tsx";
import { useLinkMutations } from "./optimistic-links.ts";
import { GolinkShell } from "./shell.tsx";
import { useGolinkShortcuts } from "./shortcuts-hook.ts";
import { useTRPC } from "./trpc.ts";

function shortUrl(short: string): string {
  const origin = "location" in globalThis ? globalThis.location.origin : "";
  return new URL(`/${encodeURIComponent(short)}`, origin || "http://go").href;
}

async function copyWithToast(
  text: string,
  okMessage: string,
  failMessage: string,
): Promise<void> {
  if (!("clipboard" in globalThis.navigator)) {
    toast.error(failMessage);
    return;
  }
  try {
    await globalThis.navigator.clipboard.writeText(text);
    toast.notify(okMessage);
  } catch {
    toast.error(failMessage);
  }
}

function useDirectorySearchParams(
  missingSlug: string | null,
  query: string,
  kindFilter: KindFilter,
) {
  const navigate = useNavigate();
  const updateSearch = useCallback(
    (patch: {
      readonly missing?: string | null;
      readonly q?: string;
      readonly kind?: KindFilter;
    }) => {
      const next: Record<string, string> = {};
      const missing = patch.missing === undefined ? missingSlug : patch.missing;
      const q = patch.q ?? query;
      const kind = patch.kind ?? kindFilter;
      if (missing !== null && missing.length > 0) next["missing"] = missing;
      if (q.length > 0) next["q"] = q;
      if (kind !== "all") next["kind"] = kind;
      void navigate({ to: "/", search: next, replace: true });
    },
    [kindFilter, missingSlug, navigate, query],
  );
  return {
    clearMissingSlug: useCallback(() => {
      updateSearch({ missing: null });
    }, [updateSearch]),
    setQuery: useCallback(
      (nextQuery: string) => {
        updateSearch({ q: nextQuery });
      },
      [updateSearch],
    ),
    setKindFilter: useCallback(
      (nextKind: KindFilter) => {
        updateSearch({ kind: nextKind });
      },
      [updateSearch],
    ),
  };
}

function useLinkFormHandlers(
  setStatusMessage: (message: string | null) => void,
  setActionError: (message: string | null) => void,
) {
  const [formRequest, setFormRequest] = useState<LinkFormRequest | null>(null);
  const openForm = useCallback(
    (mode: FormMode, short: string, target: string): void => {
      setStatusMessage(null);
      setActionError(null);
      setFormRequest({ mode, short, target });
    },
    [setActionError, setStatusMessage],
  );
  const handleNewLink = useCallback(
    (prefill = ""): void => {
      openForm({ kind: "create" }, prefill, "");
    },
    [openForm],
  );
  const handleEditLink = useCallback(
    (item: LinkItem): void => {
      openForm({ kind: "edit", short: item.short }, item.short, item.targetUrl);
    },
    [openForm],
  );
  const handleOverrideLink = useCallback(
    (item: LinkItem): void => {
      if (item.kind === "manual") {
        handleEditLink(item);
        return;
      }
      openForm(
        {
          kind: "override",
          short: item.short,
          dynamicKind: item.kind,
          previousTargetUrl: item.targetUrl,
        },
        item.short,
        item.targetUrl,
      );
    },
    [handleEditLink, openForm],
  );
  const handleCopyShortlink = useCallback((item: LinkItem): void => {
    void copyWithToast(
      shortUrl(item.short),
      `Copied go/${item.short}`,
      `Unable to copy go/${item.short}`,
    );
  }, []);
  const handleCopyDestination = useCallback((item: LinkItem): void => {
    void copyWithToast(
      item.targetUrl,
      `Copied destination for go/${item.short}`,
      `Unable to copy destination for go/${item.short}`,
    );
  }, []);
  return {
    formRequest,
    setFormRequest,
    handleNewLink,
    handleEditLink,
    handleOverrideLink,
    handleCopyShortlink,
    handleCopyDestination,
  };
}

export function App({
  theme,
  missingSlug,
  query = "",
  kindFilter = "all",
}: {
  readonly theme: ThemeStore;
  /** `?missing=`: a go/ name that did not resolve. */
  readonly missingSlug: string | null;
  /** `?q=`: URL-synced search query. */
  readonly query?: string;
  /** `?kind=`: URL-synced source filter. */
  readonly kindFilter?: KindFilter;
}) {
  const trpc = useTRPC();
  const directoryQuery = useQuery(trpc.links.list.queryOptions());
  const directoryState = Loaded.fromQuery(directoryQuery);
  const directory = Loaded.getOrElse(directoryState, null);
  const { clearMissingSlug, setQuery, setKindFilter } =
    useDirectorySearchParams(missingSlug, query, kindFilter);

  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<LinkItem | null>(null);
  const [currentRowKey, setCurrentRowKey] = useState<string | undefined>();
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const {
    formRequest,
    setFormRequest,
    handleNewLink,
    handleEditLink,
    handleOverrideLink,
    handleCopyShortlink,
    handleCopyDestination,
  } = useLinkFormHandlers(setStatusMessage, setActionError);

  const writesEnabled = directory?.writesEnabled === true;
  const links = useMemo(() => directory?.links ?? [], [directory]);
  const shortcuts = directory?.shortcuts ?? [];
  const counts = useMemo(() => computeKindCounts(links), [links]);
  const activeMissingSlug = useMemo(
    () =>
      missingSlug === null || links.some((item) => item.short === missingSlug)
        ? null
        : missingSlug,
    [links, missingSlug],
  );
  const filteredLinks = useMemo(() => {
    const normalizedQuery = query.trim().toLowerCase();
    return links.filter((item) =>
      matchesSearchAndKind(item, normalizedQuery, kindFilter),
    );
  }, [kindFilter, links, query]);
  const currentRow = useMemo(
    () =>
      currentRowKey === undefined
        ? undefined
        : filteredLinks.find((item) => item.short === currentRowKey),
    [currentRowKey, filteredLinks],
  );

  const { deletingShort, save, remove } = useLinkMutations({
    writesEnabled,
    onSaved: () => {
      clearMissingSlug();
      setFormRequest(null);
    },
    onStatusMessage: setStatusMessage,
    onActionError: setActionError,
  });

  const { registry: shortcutRegistry, mountRef } = useGolinkShortcuts({
    writesEnabled,
    currentRow,
    blocked: formRequest !== null || pendingDelete !== null || shortcutsOpen,
    searchInputRef,
    onNewLink: () => {
      handleNewLink();
    },
    onEdit: handleEditLink,
    onOverride: handleOverrideLink,
    onCopyShortlink: handleCopyShortlink,
    onToggleShortcuts: () => {
      setShortcutsOpen((open) => !open);
    },
  });

  const { map: mapLoaded } = Loaded;
  return (
    <GolinkShell
      theme={theme}
      counts={counts}
      shortcutCount={shortcuts.length}
      kindFilter={kindFilter}
      onKindFilterChange={setKindFilter}
      links={links}
      writesEnabled={writesEnabled}
      onNewLink={() => {
        handleNewLink();
      }}
      onOpenShortcuts={() => {
        setShortcutsOpen(true);
      }}
    >
      <main id="main" ref={mountRef}>
        <DirectoryHeader
          searchInputRef={searchInputRef}
          query={query}
          loaded={directory !== null}
          writesEnabled={writesEnabled}
          onQueryChange={setQuery}
          onNewLink={() => {
            handleNewLink();
          }}
        />
        {activeMissingSlug !== null && (
          <MissingSlugBanner
            slug={activeMissingSlug}
            writesEnabled={writesEnabled}
            onCreate={() => {
              handleNewLink(activeMissingSlug);
            }}
            onDismiss={clearMissingSlug}
          />
        )}
        {actionError !== null && (
          <Banner severity="error" role="alert">
            {actionError}
          </Banner>
        )}
        {statusMessage !== null && (
          <Banner severity="ok" label="Done">
            {statusMessage}
          </Banner>
        )}
        <p role="status" aria-live="polite" className="ui-sr-only">
          {statusMessage ?? ""}
        </p>
        <FigureStrip
          label="Link summary"
          figures={summaryFigures(counts, links, directory !== null)}
        />
        <LinksSection
          directory={mapLoaded(directoryState, ({ links: all }) => ({
            items: filteredLinks,
            totalCount: all.length,
          }))}
          writesEnabled={writesEnabled}
          deletingShort={deletingShort}
          currentRowKey={currentRowKey}
          onCurrentRowChange={setCurrentRowKey}
          onRetry={() => {
            void directoryQuery.refetch();
          }}
          onEdit={handleEditLink}
          onOverride={handleOverrideLink}
          onDelete={setPendingDelete}
          onCopyShortlink={handleCopyShortlink}
          onCopyDestination={handleCopyDestination}
        />
        <ShortcutsSection shortcuts={shortcuts} />
      </main>
      <LinkFormDialog
        request={formRequest}
        writesEnabled={writesEnabled}
        onSave={save}
        onClose={() => {
          setFormRequest(null);
        }}
      />
      <DeleteConfirmDialog
        item={pendingDelete}
        isDeleting={deletingShort !== null}
        onConfirm={() => {
          const item = pendingDelete;
          if (item === null) return;
          setPendingDelete(null);
          void remove(item);
        }}
        onClose={() => {
          setPendingDelete(null);
        }}
      />
      <ShortcutSheet
        registry={shortcutRegistry}
        open={shortcutsOpen}
        onOpenChange={setShortcutsOpen}
      />
    </GolinkShell>
  );
}
