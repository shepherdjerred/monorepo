import type { SessionMeta, Tag } from "@shepherdjerred/iris-protocol/sessions";
import { Tag as TagIcon } from "lucide-react";
import { SheetModalDialog } from "#src/features/mobile/mobile-sheet.tsx";
import { tagColorStyle } from "#src/features/shell/tags/sidebar-tags-bar.tsx";
import {
  CORE_TAG_SWATCHES,
  TagCreateForm,
  TagRowItem,
} from "#src/features/shell/tags/tag-dialog-parts.tsx";

export function ManageTagsDialog({
  open,
  tags,
  pending,
  onCreateTag,
  onUpdateTag,
  onDeleteTag,
  onClose,
}: {
  readonly open: boolean;
  readonly tags: readonly Tag[];
  readonly pending: boolean;
  readonly onCreateTag: (input: {
    readonly name: string;
    readonly color: string;
  }) => void;
  readonly onUpdateTag: (input: {
    readonly id: string;
    readonly name: string;
    readonly color: string;
  }) => void;
  readonly onDeleteTag: (id: string) => void;
  readonly onClose: () => void;
}) {
  return (
    <SheetModalDialog
      open={open}
      title="Tags & Labels"
      titleId="iris-manage-tags-title"
      closeLabel="Close tags dialog"
      onClose={onClose}
    >
      <TagCreateForm
        label="New tag"
        placeholder="e.g. Work, Finance, Travel"
        submitLabel="Create"
        defaultColor={CORE_TAG_SWATCHES[0]?.hex ?? "#c2593a"}
        pending={pending}
        onSubmitTag={onCreateTag}
      />

      <hr className="iris-ui-divider" />

      {tags.length === 0 ? (
        <p className="iris-message-meta" style={{ margin: 0 }}>
          No tags yet. Create one above to organize and filter chats in the
          sidebar.
        </p>
      ) : (
        <ul className="iris-tag-manage-list" role="list" aria-label="All tags">
          {tags.map((tag) => (
            <TagRowItem
              key={tag.id}
              tag={tag}
              pending={pending}
              onUpdate={onUpdateTag}
              onDelete={onDeleteTag}
            />
          ))}
        </ul>
      )}
    </SheetModalDialog>
  );
}

export function ChatTagsDialog({
  session,
  tags,
  pending,
  onSetSessionTags,
  onCreateAndApplyTag,
  onOpenManageTags,
  onClose,
}: {
  readonly session: SessionMeta | null;
  readonly tags: readonly Tag[];
  readonly pending: boolean;
  readonly onSetSessionTags: (
    sessionId: string,
    tagIds: readonly string[],
  ) => void;
  readonly onCreateAndApplyTag: (
    sessionId: string,
    input: { readonly name: string; readonly color: string },
  ) => void;
  readonly onOpenManageTags: () => void;
  readonly onClose: () => void;
}) {
  const assignedSet = new Set(session?.tagIds);

  const toggleTag = (tagId: string) => {
    if (session === null) return;
    const next = assignedSet.has(tagId)
      ? session.tagIds.filter((id) => id !== tagId)
      : [...session.tagIds, tagId];
    onSetSessionTags(session.id, next);
  };

  return (
    <SheetModalDialog
      open={session !== null}
      title={session === null ? "Tags" : `Tags · ${session.title}`}
      titleId="iris-chat-tags-title"
      closeLabel="Close chat tags dialog"
      onClose={onClose}
    >
      {tags.length > 0 ? (
        <div
          className="iris-tag-picker-list"
          role="group"
          aria-label="Assign tags"
        >
          {tags.map((tag) => (
            <label
              key={tag.id}
              className="iris-tag-picker-option"
              style={tagColorStyle(tag.color)}
            >
              <input
                type="checkbox"
                checked={assignedSet.has(tag.id)}
                disabled={pending}
                onChange={() => {
                  toggleTag(tag.id);
                }}
              />
              <TagIcon
                size={11}
                className="iris-tag-glyph"
                aria-hidden="true"
              />
              <span className="iris-nav-title">{tag.name}</span>
            </label>
          ))}
        </div>
      ) : (
        <p className="iris-message-meta" style={{ margin: 0 }}>
          Create your first tag below to label this chat.
        </p>
      )}

      <hr className="iris-ui-divider" />

      <TagCreateForm
        label="Quick-create & apply tag"
        placeholder="Tag name"
        submitLabel="Add"
        defaultColor={CORE_TAG_SWATCHES[2]?.hex ?? "#4b8a64"}
        pending={pending}
        disabled={session === null}
        onSubmitTag={(input) => {
          if (session !== null) onCreateAndApplyTag(session.id, input);
        }}
      />

      <div
        className="iris-dialog-footer"
        style={{ justifyContent: "space-between" }}
      >
        <button
          type="button"
          className="iris-btn iris-btn-ghost iris-btn-sm"
          onClick={() => {
            onClose();
            onOpenManageTags();
          }}
        >
          Manage all tags…
        </button>
        <button
          type="button"
          className="iris-btn iris-btn-sm"
          onClick={onClose}
        >
          Done
        </button>
      </div>
    </SheetModalDialog>
  );
}
