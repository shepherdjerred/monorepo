import type {
  SessionMeta,
  Tag as ChatTag,
} from "@shepherdjerred/iris-protocol/sessions";
import { useQuery } from "@tanstack/react-query";
import { useCallback, useMemo, useRef, useState } from "react";
import type { ChatActionHandlers } from "#src/features/shell/chat-actions-menu.tsx";
import {
  closeAnimatedDialog,
  DIALOG_LIGHT_DISMISS_ATTRS,
  useDialogLightDismiss,
} from "#src/features/shell/menu-hooks.tsx";
import {
  PaletteKbdFooter,
  PaletteSearchBar,
  PaletteToolbar,
} from "#src/features/shell/palette/palette-chrome.tsx";
import {
  buildActiveTopicActions,
  buildGroupedMessageItems,
  buildPaletteActions,
  buildSessionPaletteItems,
  type PaletteItem,
  type PaletteScope,
  type ShellCommandCallbacks,
} from "#src/features/shell/palette/palette-items.tsx";
import { PaletteResultsList } from "#src/features/shell/palette/palette-results.tsx";
import type { MessageSearchHit } from "#src/features/shell/palette/search-utils.ts";
import {
  toggleStreamerMode,
  useStreamerMode,
} from "#src/sync/streamer-mode.ts";
import { useTRPC } from "#src/sync/trpc.ts";

const EMPTY_HITS: readonly MessageSearchHit[] = [];
const EMPTY_EXPANDED: ReadonlySet<string> = new Set();
const SEARCH_DEBOUNCE_MS = 160;
const SCOPE_ORDER: readonly PaletteScope[] = [
  "all",
  "chats",
  "messages",
  "actions",
];

type CommandPaletteProps = ShellCommandCallbacks &
  ChatActionHandlers & {
    readonly open: boolean;
    readonly activeSessionId: string;
    readonly sessions: readonly SessionMeta[];
    readonly tags: readonly ChatTag[];
    readonly hasKvm: boolean;
    readonly vaultUrl: string | null;
    readonly onClose: () => void;
  };

function filterByNeedle(
  list: readonly PaletteItem[],
  needle: string,
): readonly PaletteItem[] {
  if (needle === "") return list;
  return list.filter((item) =>
    `${item.label} ${item.hint} ${item.searchText ?? ""}`
      .toLowerCase()
      .includes(needle),
  );
}

function useCommandPaletteItems(
  props: CommandPaletteProps,
  state: {
    readonly trimmedQuery: string;
    readonly debouncedQuery: string;
    readonly scope: PaletteScope;
    readonly selectedTagId: string | null;
    readonly includeArchived: boolean;
    readonly expandedSessions: ReadonlySet<string>;
  },
) {
  const { open, sessions, tags, onClose, onNavigateSession } = props;
  const {
    trimmedQuery,
    debouncedQuery,
    scope,
    selectedTagId,
    includeArchived,
    expandedSessions,
  } = state;
  const streamerMode = useStreamerMode();
  const trpc = useTRPC();

  const activeSearchQuery =
    open && trimmedQuery.length >= 2 ? debouncedQuery : "";
  const searchEnabled = activeSearchQuery.length >= 2 && scope !== "actions";
  const searchQuery = useQuery({
    ...trpc.sessions.search.queryOptions({
      query: activeSearchQuery,
      includeArchived,
      limit: 36,
    }),
    enabled: searchEnabled,
    staleTime: 15_000,
  });
  const searchHits = searchEnabled
    ? (searchQuery.data?.hits ?? EMPTY_HITS)
    : EMPTY_HITS;

  const sessionsById = useMemo(
    () => new Map(sessions.map((s) => [s.id, s])),
    [sessions],
  );
  const tagsById = useMemo(() => new Map(tags.map((t) => [t.id, t])), [tags]);
  const needle = trimmedQuery.toLowerCase();

  const chatItems = useMemo(
    () =>
      filterByNeedle(
        buildSessionPaletteItems({
          sessions,
          tags,
          includeArchived,
          selectedTagId,
          onClose,
          onNavigateSession,
        }),
        needle,
      ),
    [
      sessions,
      tags,
      includeArchived,
      selectedTagId,
      onClose,
      onNavigateSession,
      needle,
    ],
  );

  const actionItems = useMemo(() => {
    if (selectedTagId !== null) return [];
    const activeTopic = sessions.find(
      (s) => s.id === props.activeSessionId && s.kind === "topic",
    );
    const allActions = [
      ...buildPaletteActions({
        hasKvm: props.hasKvm,
        vaultUrl: props.vaultUrl,
        streamerMode,
        onToggleStreamerMode: () => {
          toggleStreamerMode();
        },
        onClose,
        onNavigateSession,
        onNewChat: props.onNewChat,
        onOpenContext: props.onOpenContext,
        onOpenKvm: props.onOpenKvm,
        onOpenApprovals: props.onOpenApprovals,
        onOpenManageTags: props.onOpenManageTags,
        onOpenSettings: props.onOpenSettings,
        onOpenShortcuts: props.onOpenShortcuts,
        onRunHeartbeat: props.onRunHeartbeat,
      }),
      ...buildActiveTopicActions({
        activeTopic,
        onClose,
        onRenameChat: props.onRenameChat,
        onEditTags: props.onEditTags,
        onTogglePinChat: props.onTogglePinChat,
        onToggleArchiveChat: props.onToggleArchiveChat,
        onDeleteChat: props.onDeleteChat,
      }),
    ];
    return filterByNeedle(allActions, needle);
  }, [
    props,
    sessions,
    selectedTagId,
    streamerMode,
    onClose,
    onNavigateSession,
    needle,
  ]);

  const groupedMessages = useMemo(
    () =>
      buildGroupedMessageItems({
        hits: searchHits,
        sessionsById,
        tagsById,
        selectedTagId,
        expandedSessions,
        onClose,
        onNavigateSession,
      }),
    [
      searchHits,
      sessionsById,
      tagsById,
      selectedTagId,
      expandedSessions,
      onClose,
      onNavigateSession,
    ],
  );

  const items = useMemo<readonly PaletteItem[]>(() => {
    switch (scope) {
      case "chats":
        return chatItems;
      case "messages":
        return groupedMessages.items;
      case "actions":
        return actionItems;
      case "all":
        return [...chatItems, ...groupedMessages.items, ...actionItems];
    }
  }, [scope, chatItems, groupedMessages.items, actionItems]);

  return {
    items,
    counts: {
      all: chatItems.length + groupedMessages.groupCount + actionItems.length,
      chats: chatItems.length,
      messages: groupedMessages.groupCount,
      actions: actionItems.length,
    } satisfies Readonly<Record<PaletteScope, number>>,
    searchingMessages: searchEnabled && searchQuery.isFetching,
  };
}

export function CommandPalette(props: CommandPaletteProps) {
  const { open, tags, onClose } = props;
  const dialogRef = useRef<HTMLDialogElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [query, setQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [scope, setScope] = useState<PaletteScope>("all");
  const [selectedTagId, setSelectedTagId] = useState<string | null>(null);
  const [includeArchived, setIncludeArchived] = useState(false);
  const [expandedSessions, setExpandedSessions] =
    useState<ReadonlySet<string>>(EMPTY_EXPANDED);
  const [activeIndex, setActiveIndex] = useState(0);

  useDialogLightDismiss(dialogRef, open);

  const clearDebounceTimer = useCallback(() => {
    clearTimeout(debounceTimerRef.current ?? undefined);
    debounceTimerRef.current = null;
  }, []);

  const syncDialogRef = useCallback(
    (dialog: HTMLDialogElement | null) => {
      dialogRef.current = dialog;
      if (dialog === null) return;
      if (open && !dialog.open) {
        delete dialog.dataset["closing"];
        dialog.showModal();
        inputRef.current?.focus();
      } else if (!open && dialog.open) {
        clearDebounceTimer();
        closeAnimatedDialog(dialog);
      }
      return () => {
        clearDebounceTimer();
        dialogRef.current = null;
      };
    },
    [open, clearDebounceTimer],
  );

  const { items, counts, searchingMessages } = useCommandPaletteItems(props, {
    trimmedQuery: query.trim(),
    debouncedQuery,
    scope,
    selectedTagId,
    includeArchived,
    expandedSessions,
  });

  const clampedIndex =
    items.length === 0 ? 0 : Math.min(activeIndex, items.length - 1);

  return (
    <dialog
      ref={syncDialogRef}
      className="iris-palette-dialog"
      aria-labelledby="iris-palette-title"
      {...DIALOG_LIGHT_DISMISS_ATTRS}
      onClose={() => {
        clearDebounceTimer();
        if (dialogRef.current !== null) dialogRef.current.returnValue = "";
        setQuery("");
        setDebouncedQuery("");
        setScope("all");
        setSelectedTagId(null);
        setIncludeArchived(false);
        setExpandedSessions(EMPTY_EXPANDED);
        setActiveIndex(0);
        onClose();
      }}
    >
      <div className="iris-palette-inner">
        <h1 id="iris-palette-title" className="visually-hidden">
          Search Chats and Commands
        </h1>

        <PaletteSearchBar
          inputRef={inputRef}
          query={query}
          itemCount={items.length}
          onQueryChange={(next) => {
            setQuery(next);
            clearDebounceTimer();
            const nextTrimmed = next.trim();
            if (nextTrimmed.length < 2) setDebouncedQuery("");
            else {
              debounceTimerRef.current = setTimeout(() => {
                debounceTimerRef.current = null;
                setDebouncedQuery(nextTrimmed);
              }, SEARCH_DEBOUNCE_MS);
            }
            setExpandedSessions(EMPTY_EXPANDED);
            setActiveIndex(0);
          }}
          onMoveIndex={(delta) => {
            setActiveIndex(
              (prev) => (prev + delta + items.length) % items.length,
            );
            requestAnimationFrame(() => {
              listRef.current
                ?.querySelector<HTMLElement>('[data-active="true"]')
                ?.scrollIntoView({ block: "nearest" });
            });
          }}
          onCycleScope={(reverse) => {
            const idx = SCOPE_ORDER.indexOf(scope);
            const next =
              SCOPE_ORDER[
                (idx + (reverse ? -1 : 1) + SCOPE_ORDER.length) %
                  SCOPE_ORDER.length
              ] ?? "all";
            setScope(next);
            setActiveIndex(0);
          }}
          onConfirm={() => {
            items[clampedIndex]?.onSelect();
          }}
          onRequestClose={() => {
            closeAnimatedDialog(dialogRef.current);
          }}
        />

        <PaletteToolbar
          scope={scope}
          counts={counts}
          tags={tags}
          selectedTagId={selectedTagId}
          includeArchived={includeArchived}
          onSelectScope={(next) => {
            setScope(next);
            setActiveIndex(0);
          }}
          onSelectTag={(tagId) => {
            setSelectedTagId(tagId);
            setActiveIndex(0);
          }}
          onToggleArchived={() => {
            setIncludeArchived((prev) => !prev);
            setActiveIndex(0);
          }}
        />

        <div ref={listRef} className="iris-palette-results iris-palette-list">
          <PaletteResultsList
            items={items}
            activeIndex={clampedIndex}
            searchingMessages={searchingMessages}
            expandedSessions={expandedSessions}
            onToggleExpandSession={(sid) => {
              setExpandedSessions((prev) => {
                const next = new Set(prev);
                if (next.has(sid)) next.delete(sid);
                else next.add(sid);
                return next;
              });
            }}
            onHoverIndex={setActiveIndex}
          />
        </div>

        <PaletteKbdFooter />
      </div>
    </dialog>
  );
}
