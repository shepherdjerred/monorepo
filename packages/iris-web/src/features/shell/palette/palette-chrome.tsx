import type { Tag as ChatTag } from "@shepherdjerred/iris-protocol/sessions";
import { Archive, Search, Tag, X } from "lucide-react";
import type { RefObject } from "react";
import type { PaletteScope } from "#src/features/shell/palette/palette-items.tsx";
import { tagColorStyle } from "#src/features/shell/tags/sidebar-tags-bar.tsx";

const SCOPE_TABS: readonly {
  readonly id: PaletteScope;
  readonly label: string;
}[] = [
  { id: "all", label: "All" },
  { id: "chats", label: "Chats" },
  { id: "messages", label: "Messages" },
  { id: "actions", label: "Actions" },
];

export function PaletteSearchBar({
  inputRef,
  query,
  itemCount,
  onQueryChange,
  onMoveIndex,
  onCycleScope,
  onConfirm,
  onRequestClose,
}: {
  readonly inputRef: RefObject<HTMLInputElement | null>;
  readonly query: string;
  readonly itemCount: number;
  readonly onQueryChange: (next: string) => void;
  readonly onMoveIndex: (delta: number) => void;
  readonly onCycleScope: (reverse: boolean) => void;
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
        aria-label="Search chats, messages, tags, and commands"
        placeholder="Search chats, messages, tags, or commands…"
        value={query}
        onChange={(event) => {
          onQueryChange(event.target.value);
        }}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            onRequestClose();
          } else if (event.key === "Tab") {
            event.preventDefault();
            onCycleScope(event.shiftKey);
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
      {query === "" ? null : (
        <button
          type="button"
          className="iris-palette-clear-btn"
          aria-label="Clear search"
          onClick={() => {
            onQueryChange("");
            inputRef.current?.focus();
          }}
        >
          <X size={12} aria-hidden="true" />
        </button>
      )}
      <button
        type="button"
        className="iris-palette-esc"
        aria-label="Close search"
        onClick={onRequestClose}
      >
        <span className="iris-desktop-only">Esc</span>
        <span className="iris-mobile-only">Cancel</span>
      </button>
    </div>
  );
}

export function PaletteToolbar({
  scope,
  counts,
  tags,
  selectedTagId,
  includeArchived,
  onSelectScope,
  onSelectTag,
  onToggleArchived,
}: {
  readonly scope: PaletteScope;
  readonly counts: Readonly<Record<PaletteScope, number>>;
  readonly tags: readonly ChatTag[];
  readonly selectedTagId: string | null;
  readonly includeArchived: boolean;
  readonly onSelectScope: (scope: PaletteScope) => void;
  readonly onSelectTag: (tagId: string | null) => void;
  readonly onToggleArchived: () => void;
}) {
  return (
    <div className="iris-palette-toolbar">
      <div className="iris-palette-toolbar-row">
        <div
          className="iris-palette-scopes"
          role="tablist"
          aria-label="Search scope"
        >
          {SCOPE_TABS.map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={scope === tab.id}
              className="iris-palette-scope-btn"
              onClick={() => {
                onSelectScope(tab.id);
              }}
            >
              <span>{tab.label}</span>
              {counts[tab.id] > 0 ? (
                <span className="iris-palette-scope-count">
                  {counts[tab.id]}
                </span>
              ) : null}
            </button>
          ))}
        </div>
        <button
          type="button"
          className="iris-palette-archived-btn"
          aria-pressed={includeArchived}
          onClick={onToggleArchived}
        >
          <Archive size={12} aria-hidden="true" />
          <span>Archived</span>
        </button>
      </div>

      {scope !== "actions" && tags.length > 0 ? (
        <div
          className="iris-palette-tag-strip"
          role="group"
          aria-label="Filter search by tag"
        >
          {tags.map((tag) => {
            const active = selectedTagId === tag.id;
            return (
              <button
                key={tag.id}
                type="button"
                className="iris-tag-chip iris-palette-tag-chip"
                style={tagColorStyle(tag.color)}
                aria-pressed={active}
                onClick={() => {
                  onSelectTag(active ? null : tag.id);
                }}
              >
                <Tag size={10} className="iris-tag-glyph" aria-hidden="true" />
                <span>{tag.name}</span>
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}

export function PaletteKbdFooter() {
  return (
    <footer
      className="iris-palette-kbd-footer iris-desktop-only"
      aria-hidden="true"
    >
      <span>
        <kbd className="iris-kbd">↑↓</kbd> Navigate
      </span>
      <span className="iris-palette-kbd-sep">·</span>
      <span>
        <kbd className="iris-kbd">Tab</kbd> Filter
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
  );
}
