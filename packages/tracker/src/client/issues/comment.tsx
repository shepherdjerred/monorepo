import { useState } from "react";
import { Pencil, Trash2 } from "lucide-react";
import type { IssueDetailData } from "#client/data/api.ts";
import { deleteComment, editComment } from "#client/data/detail-mutations.ts";
import { queryClient } from "#client/data/api.ts";
import { issueKey } from "#client/data/cache.ts";
import { textWasSaved } from "#client/data/pending-drafts.ts";
import { useDraft } from "#client/data/use-draft.ts";
import {
  Button,
  Dialog,
  DialogClose,
  IconButton,
  Textarea,
} from "@shepherdjerred/console-ui";
import { Markdown } from "#client/ui/markdown.tsx";

/**
 * A comment's body in the issue's timeline, which already names its author
 * and time: the text, or its editor, and the edit and delete buttons.
 */
export function Comment({
  identifier,
  comment,
  disabled,
}: {
  /** The issue the comment belongs to. */
  identifier: string;
  comment: IssueDetailData["comments"][number];
  disabled: boolean;
}) {
  const draft = useDraft(`comment-edit:${comment.id}`, comment.body, {
    kind: "comment-edit",
    subject: comment.id,
    saved: (pending) => textWasSaved(pending, comment.body),
    recheck: () =>
      queryClient.invalidateQueries({ queryKey: issueKey(identifier) }),
    notice: "Restored your unsent comment edit",
  });
  // An edit left unfinished is still open when the issue is opened again.
  const [wasEditing, setEditing] = useState(draft.dirty);
  const editing = wasEditing || draft.restored;
  const [confirmDelete, setConfirmDelete] = useState(false);
  // A comment still being posted has no server id to edit or delete yet.
  const locked = disabled || comment.id.startsWith("optimistic-");
  async function save() {
    // The edit stops being a draft once sent; a refused save brings it back
    // and reopens the editor.
    setEditing(false);
    const outcome = await draft.send(
      ({ text }) => editComment(identifier, comment, text),
      draft.text,
    );
    if (!outcome.ok) {
      setEditing(true);
    }
  }
  return (
    <article className="comment">
      {editing ? (
        <form
          className="comment-edit"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <Textarea
            aria-label="Edit comment"
            required
            value={draft.text}
            onChange={(e) => {
              draft.setText(e.target.value);
            }}
          />
          <div className="comment-actions">
            <Button
              onClick={() => {
                draft.reset(comment.body);
                setEditing(false);
              }}
            >
              Cancel
            </Button>
            <Button type="submit" variant="primary">
              Save comment
            </Button>
          </div>
        </form>
      ) : (
        <>
          <Markdown body={comment.body} />
          <div className="comment-actions">
            <IconButton
              icon={Pencil}
              label="Edit comment"
              disabled={locked}
              onClick={() => {
                draft.reset(comment.body);
                setEditing(true);
              }}
            />
            <IconButton
              icon={Trash2}
              label="Delete comment"
              disabled={locked}
              onClick={() => {
                setConfirmDelete(true);
              }}
            />
          </div>
        </>
      )}
      <Dialog
        title="Delete comment?"
        size="sm"
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        description="The original text remains in the audit history."
        actions={
          <>
            <DialogClose render={<Button />}>Cancel</DialogClose>
            <Button
              variant="danger"
              onClick={() => {
                setConfirmDelete(false);
                void deleteComment(identifier, comment);
              }}
            >
              Delete comment
            </Button>
          </>
        }
      />
    </article>
  );
}
