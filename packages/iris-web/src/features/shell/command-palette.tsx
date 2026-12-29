import type { SessionMeta } from "@shepherdjerred/iris-protocol/sessions";
import { useQuery } from "@tanstack/react-query";
import { Search } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  closeAnimatedDialog,
  DIALOG_LIGHT_DISMISS_ATTRS,
  useDialogLightDismiss,
} from "#src/features/shell/menu-hooks.tsx";
import {
  buildActiveTopicActions,
  buildPaletteActions,
  buildSessionPaletteItems,
  PaletteResultsList,
  type MessageSearchHit,
  type PaletteItem,
  type ShellCommandCallbacks,
  type SnippetSegment,
} from "#src/features/shell/palette-items.tsx";
import { useTRPC } from "#src/sync/trpc.ts";

const EMPTY_HITS: readonly MessageSearchHit[] = [];
const SEARCH_DEBOUNCE_MS = 180;
const MARK_START = "\u{E000}";
const MARK_END = "\u{E001}";

function pushSegment(
  segments: SnippetSegment[],
  offset: number,
  raw: string,
  mark: boolean,
): void {
  const text = raw.replaceAll(MARK_END, "");
  if (text !== "") segments.push({ offset, text, mark });
}

function parseSnippetSegments(snippet: string): readonly SnippetSegment[] {
  const segments: SnippetSegment[] = [];
  let offset = 0;
  for (const [idx, chunk] of snippet.split(MARK_START).entries()) {
    if (idx === 0) {
      pushSegment(segments, offset, chunk, false);
    } else {
      const endIdx = chunk.indexOf(MARK_END);
      const marked = endIdx === -1 ? chunk : chunk.slice(0, endIdx);
      pushSegment(segments, offset, marked, true);
      if (endIdx !== -1) {
        pushSegment(
          segments,
          offset + endIdx + 1,
          chunk.slice(endIdx + 1),
          false,
        );
      }
    }
    offset += chunk.length + 1;
  }
  return segments;
}

function formatRelativeHitDate(isoDate: string): string {
  const parsed = new Date(isoDate);
  if (Number.isNaN(parsed.getTime())) return "";
  const now = new Date();
  const diffSec = Math.round((now.getTime() - parsed.getTime()) / 1000);
  if (diffSec < 60) return "just now";
  const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
  const diffMin = Math.round(diffSec / 60);
  if (diffMin < 60) return rtf.format(-diffMin, "minute");
  const diffHours = Math.round(diffMin / 60);
  if (diffHours < 24) return rtf.format(-diffHours, "hour");
  const diffDays = Math.round(diffHours / 24);
  if (diffDays < 7) return rtf.format(-diffDays, "day");
  return new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    ...(parsed.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
  }).format(parsed);
}

function buildMessagePaletteItems(
  hits: readonly MessageSearchHit[],
  onClose: () => void,
  onNavigateSession: (sessionId: string, messageId?: string) => void,
): PaletteItem[] {
  return hits.map((hit) => {
    const title = hit.sessionKind === "home" ? "Home" : hit.sessionTitle;
    const when = formatRelativeHitDate(hit.createdAt);
    return {
      id: `msg-${hit.sessionId}-${hit.messageId}`,
      group: "messages",
      section: "Messages",
      label: title,
      snippetSegments: parseSnippetSegments(hit.snippet),
      hint: when === "" ? title : `${title} · ${when}`,
      onSelect: () => {
        onClose();
        onNavigateSession(hit.sessionId, hit.messageId);
      },
    };
  });
}

function PaletteSearchBar({
  inputRef,
  query,
  itemCount,
  onQueryChange,
  onMoveIndex,
  onConfirm,
  onRequestClose,
}: {
  readonly inputRef: React.RefObject<HTMLInputElement | null>;
  readonly query: string;
  readonly itemCount: number;
  readonly onQueryChange: (next: string) => void;
  readonly onMoveIndex: (delta: number) => void;
  readonly onConfirm: () => void;
  readonly onRequestClose: () => void;
}) {
  return (
    <div className="iris-palette-search-bar">
      <Search
        size={16}
        aria-hidden="true"
        className="iris-palette-search-icon"
      />
      <input
        ref={inputRef}
        type="text"
        inputMode="search"
        enterKeyHint="search"
        className="iris-palette-input"
        aria-label="Search chats, messages, and commands"
        placeholder="Search chats, messages, or commands…"
        value={query}
        onChange={(event) => {
          onQueryChange(event.target.value);
        }}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            onRequestClose();
          } else if (event.key === "ArrowDown" && itemCount > 0) {
            event.preventDefault();
            onMoveIndex(1);
          } else if (event.key === "ArrowUp" && itemCount > 0) {
            event.preventDefault();
            onMoveIndex(-1);
          } else if (event.key === "Enter") {
            event.preventDefault();
            onConfirm();
          }
        }}
      />
      <button
        type="button"
        className="iris-palette-esc"
        aria-label="Close quick switcher"
        onClick={onRequestClose}
      >
        <span className="iris-desktop-only">Esc</span>
        <span className="iris-mobile-only">Cancel</span>
      </button>
    </div>
  );
}

type CommandPaletteProps = ShellCommandCallbacks & {
  readonly open: boolean;
  readonly activeSessionId: string;
  readonly sessions: readonly SessionMeta[];
  readonly hasKvm: boolean;
  readonly vaultUrl: string | null;
  readonly onClose: () => void;
  readonly onRenameChat: (session: SessionMeta) => void;
  readonly onTogglePinChat: (session: SessionMeta) => void;
  readonly onToggleArchiveChat: (session: SessionMeta) => void;
  readonly onDeleteChat: (session: SessionMeta) => void;
};

export function CommandPalette({
  open,
  activeSessionId,
  sessions,
  hasKvm,
  vaultUrl,
  onClose,
  onNavigateSession,
  onNewChat,
  onOpenContext,
  onOpenKvm,
  onOpenApprovals,
  onOpenSettings,
  onOpenShortcuts,
  onRunHeartbeat,
  onRenameChat,
  onTogglePinChat,
  onToggleArchiveChat,
  onDeleteChat,
}: CommandPaletteProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const trpc = useTRPC();

  useDialogLightDismiss(dialogRef, open);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog === null) return;
    if (open && !dialog.open) {
      dialog.showModal();
      inputRef.current?.focus();
    } else if (!open && dialog.open) {
      closeAnimatedDialog(dialog);
    }
  }, [open]);

  const trimmedQuery = query.trim();
  useEffect(() => {
    if (!open || trimmedQuery.length < 2) return;
    const timer = setTimeout(() => {
      setDebouncedQuery(trimmedQuery);
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [open, trimmedQuery]);

  const activeSearchQuery =
    open && trimmedQuery.length >= 2 ? debouncedQuery : "";
  const searchEnabled = activeSearchQuery.length >= 2;
  const searchQuery = useQuery({
    ...trpc.sessions.search.queryOptions({
      query: activeSearchQuery,
      includeArchived: false,
      limit: 12,
    }),
    enabled: searchEnabled,
    staleTime: 15_000,
  });
  const searchHits = searchEnabled
    ? (searchQuery.data?.hits ?? EMPTY_HITS)
    : EMPTY_HITS;

  const items = useMemo<readonly PaletteItem[]>(() => {
    const activeTopic = sessions.find(
      (s) => s.id === activeSessionId && s.kind === "topic",
    );
    const all = [
      ...buildSessionPaletteItems(sessions, onClose, onNavigateSession),
      ...buildPaletteActions({
        hasKvm,
        vaultUrl,
        onClose,
        onNavigateSession,
        onNewChat,
        onOpenContext,
        onOpenKvm,
        onOpenApprovals,
        onOpenSettings,
        onOpenShortcuts,
        onRunHeartbeat,
      }),
      ...buildActiveTopicActions({
        activeTopic,
        onClose,
        onRenameChat,
        onTogglePinChat,
        onToggleArchiveChat,
        onDeleteChat,
      }),
    ];
    const needle = trimmedQuery.toLowerCase();
    const filtered =
      needle === ""
        ? all
        : all.filter(
            (item) =>
              item.label.toLowerCase().includes(needle) ||
              item.hint.toLowerCase().includes(needle),
          );
    if (searchHits.length === 0) return filtered;
    return [
      ...filtered,
      ...buildMessagePaletteItems(searchHits, onClose, onNavigateSession),
    ];
  }, [
    activeSessionId,
    sessions,
    trimmedQuery,
    searchHits,
    hasKvm,
    vaultUrl,
    onClose,
    onNavigateSession,
    onNewChat,
    onOpenContext,
    onOpenKvm,
    onOpenApprovals,
    onOpenSettings,
    onOpenShortcuts,
    onRunHeartbeat,
    onRenameChat,
    onTogglePinChat,
    onToggleArchiveChat,
    onDeleteChat,
  ]);

  const clampedIndex =
    items.length === 0 ? 0 : Math.min(activeIndex, items.length - 1);

  return (
    <dialog
      ref={dialogRef}
      className="iris-palette-dialog"
      aria-labelledby="iris-palette-title"
      {...DIALOG_LIGHT_DISMISS_ATTRS}
      onClose={() => {
        if (dialogRef.current !== null) dialogRef.current.returnValue = "";
        setQuery("");
        setDebouncedQuery("");
        setActiveIndex(0);
        onClose();
      }}
    >
      <div className="iris-palette-inner">
        <h1 id="iris-palette-title" className="visually-hidden">
          Quick Switcher
        </h1>

        <PaletteSearchBar
          inputRef={inputRef}
          query={query}
          itemCount={items.length}
          onQueryChange={(next) => {
            setQuery(next);
            if (next.trim().length < 2) setDebouncedQuery("");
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
          onConfirm={() => {
            items[clampedIndex]?.onSelect();
          }}
          onRequestClose={() => {
            closeAnimatedDialog(dialogRef.current);
          }}
        />

        <div ref={listRef} className="iris-palette-results iris-palette-list">
          <PaletteResultsList
            items={items}
            activeIndex={clampedIndex}
            searchingMessages={searchEnabled && searchQuery.isFetching}
            onHoverIndex={setActiveIndex}
          />
        </div>

        <footer
          className="iris-palette-kbd-footer iris-desktop-only"
          aria-hidden="true"
        >
          <span>
            <kbd className="iris-kbd">↑↓</kbd> Navigate
          </span>
          <span className="iris-palette-kbd-sep">·</span>
          <span>
            <kbd className="iris-kbd">↵</kbd> Open
          </span>
          <span className="iris-palette-kbd-sep">·</span>
          <span>
            <kbd className="iris-kbd">Esc</kbd> Close
          </span>
        </footer>
      </div>
    </dialog>
  );
}
