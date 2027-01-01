import type { Tag } from "@shepherdjerred/iris-protocol/sessions";
import { ChevronRight, Plus, Tag as TagIcon, X } from "lucide-react";
import { useState, type CSSProperties } from "react";

const TAGS_COLLAPSED_KEY = "iris.sidebarTagsCollapsed";
const MAX_COMPACT_TAGS = 6;

type TagStyle = CSSProperties & { readonly "--tag-color": string };

export function tagColorStyle(color: string): TagStyle {
  return { "--tag-color": color };
}

function readTagsCollapsed(): boolean {
  try {
    return globalThis.localStorage.getItem(TAGS_COLLAPSED_KEY) === "true";
  } catch {
    return false;
  }
}

export function SessionTagDots({
  tagIds,
  tagsById,
}: {
  readonly tagIds: readonly string[];
  readonly tagsById: ReadonlyMap<string, Tag>;
}) {
  const tags = tagIds.flatMap((id) => {
    const tag = tagsById.get(id);
    return tag === undefined ? [] : [tag];
  });
  if (tags.length === 0) return null;
  const visible = tags.slice(0, 3);
  const overflow = tags.slice(3);
  const overflowNames = overflow.map((t) => t.name).join(", ");

  return (
    <span className="iris-nav-tag-icons">
      {visible.map((tag) => (
        <span
          key={tag.id}
          className="iris-nav-tag-icon"
          style={tagColorStyle(tag.color)}
          data-iris-tooltip={`Tag: ${tag.name}`}
        >
          <TagIcon size={11} aria-hidden="true" />
          <span className="visually-hidden">Tag: {tag.name}</span>
        </span>
      ))}
      {overflow.length > 0 ? (
        <span
          className="iris-nav-tag-more"
          data-iris-tooltip={`More tags: ${overflowNames}`}
        >
          +{overflow.length}
        </span>
      ) : null}
    </span>
  );
}

function SidebarTagChip({
  tag,
  active,
  count,
  onToggle,
}: {
  readonly tag: Tag;
  readonly active: boolean;
  readonly count: number;
  readonly onToggle: (tagId: string) => void;
}) {
  return (
    <button
      type="button"
      className="iris-tag-chip iris-sidebar-tag-chip"
      style={tagColorStyle(tag.color)}
      aria-pressed={active}
      data-iris-tooltip={
        active
          ? `Remove "${tag.name}" filter`
          : `Filter by "${tag.name}" (${String(count)} ${count === 1 ? "chat" : "chats"})`
      }
      onClick={() => {
        onToggle(tag.id);
      }}
    >
      <TagIcon size={10} className="iris-tag-glyph" aria-hidden="true" />
      <span className="iris-tag-chip-label">{tag.name}</span>
      {active ? (
        <X size={10} className="iris-tag-chip-x" aria-hidden="true" />
      ) : count > 0 ? (
        <span className="iris-tag-chip-count">{count}</span>
      ) : null}
    </button>
  );
}

export function SidebarTagsFilterBar({
  tags,
  tagCounts,
  selectedTagIds,
  onToggleTagFilter,
  onClearTagFilter,
  onOpenManageTags,
}: {
  readonly tags: readonly Tag[];
  readonly tagCounts: ReadonlyMap<string, number>;
  readonly selectedTagIds: readonly string[];
  readonly onToggleTagFilter: (tagId: string) => void;
  readonly onClearTagFilter: () => void;
  readonly onOpenManageTags: () => void;
}) {
  const [collapsed, setCollapsed] = useState(readTagsCollapsed);
  const [showAll, setShowAll] = useState(false);
  const activeSet = new Set(selectedTagIds);
  const hasFilter = selectedTagIds.length > 0;

  const toggleCollapsed = () => {
    setCollapsed((prev) => {
      const next = !prev;
      try {
        globalThis.localStorage.setItem(TAGS_COLLAPSED_KEY, String(next));
      } catch (error: unknown) {
        console.warn(
          "[iris] Could not persist sidebar tags collapsed state:",
          error,
        );
      }
      return next;
    });
  };

  const selectedTags = tags.filter((t) => activeSet.has(t.id));
  const hasHiddenSelected = tags
    .slice(MAX_COMPACT_TAGS)
    .some((t) => activeSet.has(t.id));
  const expandedList = showAll || hasHiddenSelected;
  const visibleTags = collapsed
    ? selectedTags
    : expandedList
      ? tags
      : tags.slice(0, MAX_COMPACT_TAGS);
  const hiddenCount = collapsed
    ? 0
    : Math.max(0, tags.length - visibleTags.length);

  return (
    <div className="iris-sidebar-tags">
      <div className="iris-sidebar-tags-head">
        <button
          type="button"
          className="iris-sidebar-tags-toggle"
          aria-expanded={!collapsed}
          onClick={toggleCollapsed}
        >
          <ChevronRight
            size={11}
            className="iris-sidebar-tags-chevron"
            data-open={collapsed ? "false" : "true"}
            aria-hidden="true"
          />
          <span>Tags</span>
          {hasFilter ? (
            <span className="iris-tag-active-badge">
              {selectedTagIds.length}
            </span>
          ) : null}
        </button>
        <div className="iris-sidebar-tags-actions">
          {hasFilter ? (
            <button
              type="button"
              className="iris-tag-clear-btn"
              onClick={onClearTagFilter}
            >
              Clear
            </button>
          ) : null}
          <button
            type="button"
            className="iris-icon-btn"
            style={{ width: 22, height: 22 }}
            aria-label="Manage tags"
            data-iris-tooltip="Create or manage tags"
            onClick={onOpenManageTags}
          >
            <Plus size={13} aria-hidden="true" />
          </button>
        </div>
      </div>

      {visibleTags.length > 0 ? (
        <div
          className="iris-tag-filter-chips"
          role="group"
          aria-label="Filter chats by tag"
        >
          {visibleTags.map((tag) => (
            <SidebarTagChip
              key={tag.id}
              tag={tag}
              active={activeSet.has(tag.id)}
              count={tagCounts.get(tag.id) ?? 0}
              onToggle={onToggleTagFilter}
            />
          ))}
          {hiddenCount > 0 ? (
            <button
              type="button"
              className="iris-tag-overflow-btn"
              onClick={() => {
                setShowAll(true);
              }}
            >
              +{hiddenCount} more
            </button>
          ) : !collapsed &&
            showAll &&
            !hasHiddenSelected &&
            tags.length > MAX_COMPACT_TAGS ? (
            <button
              type="button"
              className="iris-tag-overflow-btn"
              onClick={() => {
                setShowAll(false);
              }}
            >
              Less
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
