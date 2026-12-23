import type { CommentNode } from "@shepherdjerred/orange/shared/types.ts";
import { CommentItem, type CommentActions } from "./comment-item.tsx";

export function CommentTree(props: {
  readonly comments: readonly CommentNode[];
  readonly actions: CommentActions;
}) {
  if (props.comments.length === 0) {
    return <p className="hn-loading-box">No comments yet.</p>;
  }

  return (
    <section className="hn-comment-tree" aria-label="Comments">
      {props.comments.map((rootComment, index) => (
        <div
          key={rootComment.id}
          className={index >= 8 ? "hn-comment-root-deferred" : undefined}
        >
          <CommentItem
            comment={rootComment}
            rootId={rootComment.id}
            prevSiblingId={props.comments[index - 1]?.id ?? null}
            nextSiblingId={props.comments[index + 1]?.id ?? null}
            actions={props.actions}
          />
        </div>
      ))}
    </section>
  );
}
