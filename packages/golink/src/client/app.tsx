import { useCallback, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import {
  Banner,
  Button,
  Chip,
  FigureStrip,
  HeaderBar,
  ICONS,
  SearchField,
  useSearchShortcut,
  type ThemeStore,
} from "@shepherdjerred/console-ui";
import { Loaded } from "@shepherdjerred/loaded";
import type { LinkItem } from "#shared/contract.ts";
import {
  computeKindCounts,
  matchesSearchAndKind,
} from "./directory-filters.ts";
import { ShortcutsSection, type KindFilter } from "./directory-sections.tsx";
import {
  DeleteConfirmDialog,
  LinkFormDialog,
  MissingSlugBanner,
  type FormMode,
  type LinkFormRequest,
} from "./link-dialogs.tsx";
import { LinksSection, summaryFigures } from "./links-card.tsx";
import { GolinkShell } from "./shell.tsx";
import { errorMessage, useTRPC } from "./trpc.ts";

const AddIcon = ICONS.add;

export function App({
  theme,
  missingSlug,
}: {
  readonly theme: ThemeStore;
  /** `?missing=`: a go/ name that did not resolve. */
  readonly missingSlug: string | null;
}) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const directoryQuery = useQuery(trpc.links.list.queryOptions());
  const saveLink = useMutation(trpc.links.upsert.mutationOptions());
  const deleteLink = useMutation(trpc.links.delete.mutationOptions());
  const directoryState = Loaded.fromQuery(directoryQuery);
  const directory = Loaded.getOrElse(directoryState, null);
  const reloadDirectory = useCallback(
    async () =>
      queryClient.invalidateQueries({ queryKey: trpc.links.list.queryKey() }),
    [queryClient, trpc],
  );
  const clearMissingSlug = useCallback(() => {
    void navigate({ to: "/", search: {}, replace: true });
  }, [navigate]);

  const [formRequest, setFormRequest] = useState<LinkFormRequest | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [kindFilter, setKindFilter] = useState<KindFilter>("all");
  const [pendingDelete, setPendingDelete] = useState<LinkItem | null>(null);
  const [deletingShort, setDeletingShort] = useState<string | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  useSearchShortcut(searchInputRef);

  const writesEnabled = directory?.writesEnabled === true;
  const links = useMemo(() => directory?.links ?? [], [directory]);
  const shortcuts = directory?.shortcuts ?? [];
  const counts = useMemo(() => computeKindCounts(links), [links]);
  const activeMissingSlug = useMemo(() => {
    return missingSlug === null ||
      links.some((item) => item.short === missingSlug)
      ? null
      : missingSlug;
  }, [links, missingSlug]);

  const filteredLinks = useMemo(() => {
    const normalizedQuery = query.trim().toLowerCase();
    return links.filter((item) =>
      matchesSearchAndKind(item, normalizedQuery, kindFilter),
    );
  }, [kindFilter, links, query]);

  const openForm = (mode: FormMode, short: string, target: string): void => {
    setStatusMessage(null);
    setActionError(null);
    setFormRequest({ mode, short, target });
  };

  const handleNewLink = (prefill = ""): void => {
    openForm({ kind: "create" }, prefill, "");
  };

  const handleEditLink = (item: LinkItem): void => {
    openForm({ kind: "edit", short: item.short }, item.short, item.targetUrl);
  };

  const handleOverrideLink = (item: LinkItem): void => {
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
  };

  const save = async (short: string, targetUrl: string): Promise<void> => {
    const saved = await saveLink.mutateAsync({ short, targetUrl });
    clearMissingSlug();
    setFormRequest(null);
    setStatusMessage(`Saved go/${saved.short} → ${saved.targetUrl}`);
    await reloadDirectory();
  };

  const confirmDelete = async (): Promise<void> => {
    const item = pendingDelete;
    if (item === null || deletingShort !== null || !writesEnabled) {
      return;
    }
    setDeletingShort(item.short);
    setActionError(null);
    setStatusMessage(null);
    try {
      await deleteLink.mutateAsync({ short: item.short });
      setStatusMessage(`Deleted manual link go/${item.short}.`);
      await reloadDirectory();
    } catch (error) {
      setActionError(errorMessage(error, `Unable to delete go/${item.short}.`));
    } finally {
      setDeletingShort(null);
      setPendingDelete(null);
    }
  };

  const { map: mapLoaded } = Loaded;
  return (
    <GolinkShell
      theme={theme}
      counts={counts}
      shortcutCount={shortcuts.length}
      kindFilter={kindFilter}
      onKindFilterChange={setKindFilter}
    >
      <main id="main">
        <HeaderBar
          title="Go links"
          actions={
            <div className="golink-header-actions">
              <SearchField
                ref={searchInputRef}
                label="Search links"
                name="q"
                value={query}
                placeholder="Search links  /"
                aria-keyshortcuts="/"
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                enterKeyHint="search"
                onChange={(event) => {
                  setQuery(event.target.value);
                }}
              />
              {writesEnabled ? (
                <Button
                  variant="primary"
                  onClick={() => {
                    handleNewLink();
                  }}
                >
                  <AddIcon aria-hidden />
                  New link
                </Button>
              ) : directory === null ? null : (
                <Chip>Read-only</Chip>
              )}
            </div>
          }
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
          onRetry={() => {
            void directoryQuery.refetch();
          }}
          onEdit={handleEditLink}
          onOverride={handleOverrideLink}
          onDelete={setPendingDelete}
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
          void confirmDelete();
        }}
        onClose={() => {
          setPendingDelete(null);
        }}
      />
    </GolinkShell>
  );
}
