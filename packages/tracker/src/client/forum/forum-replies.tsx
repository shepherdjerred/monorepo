import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import {
  ArrowUpRight,
  Check,
  CornerDownRight,
  Ellipsis,
  MessageSquare,
  Pencil,
  Trash2,
} from "lucide-react";
import {
  Button,
  Field,
  FormActions,
  IconButton,
  Menu,
  MenuItem,
  MenuSeparator,
  Section,
  State,
  Timeline,
  type TimelineItem,
} from "@shepherdjerred/console-ui";
import { useTRPC } from "#client/data/api.ts";
import { currentActor } from "#client/data/identity.ts";
import { useDraft } from "#client/data/use-draft.ts";
import { Markdown, MarkdownEditor } from "#client/ui/markdown.tsx";
import { RelativeTime } from "#client/ui/time.tsx";
import { Avatar, ErrorNotice } from "#client/ui/ui.tsx";
import {
  groupForumReplies,
  useRefreshForum,
  type ForumReply,
  type PostDetail,
} from "./data.ts";
import { ForumAttachments } from "./forum-badges.tsx";
import type { PromoteTarget } from "./forum-modals.tsx";
import { EmojiReactionBar, UpvoteButton } from "./forum-reactions.tsx";

function InlineReplyEditor({
  reply,
  onDone,
}: {
  reply: ForumReply;
  onDone: () => void;
}) {
  const trpc = useTRPC();
  const [body, setBody] = useState(reply.body);
  const [attachmentIds, setAttachmentIds] = useState<string[]>([]);
  const refresh = useRefreshForum();
  const update = useMutation(
    trpc.forum.updateReply.mutationOptions({
      onSuccess: async () => {
        await refresh();
        onDone();
      },
    }),
  );
  return (
    <form
      className="forum-form"
      onSubmit={(event) => {
        event.preventDefault();
        update.mutate({
          actor: currentActor(),
          replyId: reply.id,
          body,
          attachmentIds,
        });
      }}
    >
      <MarkdownEditor
        label="Edit reply"
        required
        placeholder="Update reply…"
        value={body}
        onChange={setBody}
        onAttachments={(ids) => {
          setAttachmentIds((prev) => [...prev, ...ids]);
        }}
      />
      {update.error !== null && <ErrorNotice error={update.error} />}
      <FormActions
        submit="Save reply"
        pending={update.isPending}
        cancel={<Button onClick={onDone}>Cancel</Button>}
      />
    </form>
  );
}

function NestedReplyForm({
  postId,
  parentReplyId,
  onClose,
}: {
  postId: string;
  parentReplyId: string;
  onClose: () => void;
}) {
  const trpc = useTRPC();
  const [body, setBody] = useState("");
  const [attachmentIds, setAttachmentIds] = useState<string[]>([]);
  const refresh = useRefreshForum();
  const send = useMutation(
    trpc.forum.reply.mutationOptions({
      onSuccess: async () => {
        await refresh();
        onClose();
      },
    }),
  );
  return (
    <form
      className="forum-form forum-nested-composer"
      onSubmit={(event) => {
        event.preventDefault();
        send.mutate({
          actor: currentActor(),
          id: postId,
          parentReplyId,
          body,
          attachmentIds,
        });
      }}
    >
      <Field label="Nested reply" id={`nested-reply-${parentReplyId}`}>
        {(control) => (
          <MarkdownEditor
            id={control.id}
            label="Nested reply"
            required
            placeholder="Reply to this thread…"
            value={body}
            onChange={setBody}
            onAttachments={(ids) => {
              setAttachmentIds((prev) => [...prev, ...ids]);
            }}
          />
        )}
      </Field>
      {send.error !== null && <ErrorNotice error={send.error} />}
      <FormActions
        submit="Post sub-reply"
        pending={send.isPending}
        pendingLabel="Posting…"
        cancel={<Button onClick={onClose}>Cancel</Button>}
      />
    </form>
  );
}

type ReplyActions = {
  post: PostDetail;
  onStartEdit: () => void;
  onReplyTo: () => void;
  onPromote: (target: PromoteTarget) => void;
};

/**
 * A reply's body and what can be done with it: upvote, reactions, Reply,
 * Accept answer on a question, and the rest in its actions menu.
 */
function ReplyBody({
  reply,
  isEditing,
  onStopEdit,
  actions,
}: {
  reply: ForumReply;
  isEditing: boolean;
  onStopEdit: () => void;
  actions: ReplyActions;
}) {
  const trpc = useTRPC();
  const { post, onStartEdit, onReplyTo, onPromote } = actions;
  const refresh = useRefreshForum();
  const vote = useMutation(
    trpc.forum.vote.mutationOptions({ onSuccess: () => refresh() }),
  );
  const react = useMutation(
    trpc.forum.react.mutationOptions({ onSuccess: () => refresh() }),
  );
  const accept = useMutation(
    trpc.forum.acceptReply.mutationOptions({ onSuccess: () => refresh() }),
  );
  const remove = useMutation(
    trpc.forum.deleteReply.mutationOptions({ onSuccess: () => refresh() }),
  );

  if (reply.deleted) {
    return (
      <article id={`reply-${reply.id}`} className="forum-reply">
        <p className="ui-muted">[Reply deleted]</p>
      </article>
    );
  }

  return (
    <article
      id={`reply-${reply.id}`}
      className="forum-reply"
      aria-label={`Reply by ${reply.author.name}`}
    >
      {isEditing ? (
        <InlineReplyEditor reply={reply} onDone={onStopEdit} />
      ) : (
        <>
          <Markdown body={reply.body} />
          <ForumAttachments files={reply.attachments} headingLevel="h3" />
          <div className="forum-reply-actions">
            <UpvoteButton
              voted={reply.viewerVoted}
              count={reply.voteCount}
              disabled={vote.isPending}
              onToggle={() => {
                vote.mutate({
                  actor: currentActor(),
                  replyId: reply.id,
                  remove: reply.viewerVoted,
                });
              }}
            />
            <EmojiReactionBar
              reactions={reply.reactions}
              disabled={react.isPending}
              onToggle={(emoji, shouldRemove) => {
                react.mutate({
                  actor: currentActor(),
                  replyId: reply.id,
                  emoji,
                  remove: shouldRemove,
                });
              }}
            />
            <Button onClick={onReplyTo}>
              <CornerDownRight aria-hidden="true" />
              Reply
            </Button>
            {post.kind === "question" && (
              <Button
                disabled={accept.isPending}
                onClick={() => {
                  accept.mutate({
                    actor: currentActor(),
                    id: post.id,
                    replyId: reply.accepted ? null : reply.id,
                  });
                }}
              >
                <Check aria-hidden="true" />
                {reply.accepted ? "Unaccept answer" : "Accept answer"}
              </Button>
            )}
            <Menu
              label={`Actions for the reply by ${reply.author.name}`}
              align="end"
              trigger={
                <IconButton icon={Ellipsis} label="More reply actions" />
              }
            >
              <MenuItem icon={Pencil} onSelect={onStartEdit}>
                Edit
              </MenuItem>
              <MenuItem
                icon={ArrowUpRight}
                onSelect={() => {
                  onPromote({ replyId: reply.id, sourceBody: reply.body });
                }}
              >
                Promote to issue…
              </MenuItem>
              <MenuSeparator />
              <MenuItem
                icon={Trash2}
                danger
                disabled={remove.isPending}
                onSelect={() => {
                  remove.mutate({
                    actor: currentActor(),
                    replyId: reply.id,
                  });
                }}
              >
                Delete
              </MenuItem>
            </Menu>
          </div>
        </>
      )}
      {accept.error !== null && <ErrorNotice error={accept.error} />}
      {remove.error !== null && <ErrorNotice error={remove.error} />}
    </article>
  );
}

/** "Name replied · edited" with the author's picture and key. */
function ReplyByline({ reply }: { reply: ForumReply }) {
  if (reply.deleted) {
    return <span className="ui-muted">Reply deleted</span>;
  }
  return (
    <span className="forum-byline">
      <Avatar actor={reply.author} decorative />
      <span>
        {reply.author.name} replied
        {reply.editedAt === null ? "" : " · edited"}
      </span>
      <code className="identifier">{reply.author.key}</code>
    </span>
  );
}

function ReplyThread({
  top,
  childReplies,
  editingId,
  setEditingId,
  replying,
  setReplying,
  actions,
}: {
  top: ForumReply;
  childReplies: readonly ForumReply[];
  editingId: string | undefined;
  setEditingId: (id: string | undefined) => void;
  replying: boolean;
  setReplying: (replying: boolean) => void;
  actions: Omit<ReplyActions, "onStartEdit" | "onReplyTo">;
}) {
  const replyActions = (reply: ForumReply): ReplyActions => ({
    ...actions,
    onStartEdit: () => {
      setEditingId(reply.id);
    },
    // A reply to a sub-reply joins the same thread.
    onReplyTo: () => {
      setReplying(true);
    },
  });
  const stopEdit = () => {
    setEditingId(undefined);
  };
  return (
    <>
      <ReplyBody
        reply={top}
        isEditing={editingId === top.id}
        onStopEdit={stopEdit}
        actions={replyActions(top)}
      />
      {(childReplies.length > 0 || replying) && (
        <ol className="forum-subreplies" aria-label="Sub-replies">
          {childReplies.map((child) => (
            <li key={child.id}>
              <div className="forum-subreply-head">
                <ReplyByline reply={child} />
                {!child.deleted && (
                  <RelativeTime value={child.createdAt} className="ui-muted" />
                )}
                {child.accepted && (
                  <span className="ui-muted">· Accepted answer</span>
                )}
              </div>
              <ReplyBody
                reply={child}
                isEditing={editingId === child.id}
                onStopEdit={stopEdit}
                actions={replyActions(child)}
              />
            </li>
          ))}
          {replying && (
            <li>
              <NestedReplyForm
                postId={actions.post.id}
                parentReplyId={top.id}
                onClose={() => {
                  setReplying(false);
                }}
              />
            </li>
          )}
        </ol>
      )}
    </>
  );
}

/**
 * The replies as a console-ui `Timeline`, oldest first and split by day:
 * each top-level reply is an item whose detail holds its body and its
 * sub-replies. The composer closes the section.
 */
export function ForumRepliesSection({
  post,
  onPromote,
}: {
  post: PostDetail;
  onPromote: (target: PromoteTarget) => void;
}) {
  const trpc = useTRPC();
  const [editingId, setEditingId] = useState<string>();
  const [replyParentId, setReplyParentId] = useState<string>();
  const refresh = useRefreshForum();
  const replyDraft = useDraft(`forum:reply:${post.id}`, "", {
    kind: "forum-reply",
    subject: post.id,
    saved: () => false,
    recheck: () => refresh(),
  });

  const postReply = useMutation(
    trpc.forum.reply.mutationOptions({
      onSuccess: async () => {
        replyDraft.reset();
        await refresh();
      },
    }),
  );

  const { topLevel, childrenByParent } = groupForumReplies(post.replies);
  const items: TimelineItem[] = topLevel.map((top) => ({
    id: top.id,
    when: top.createdAt,
    ...(top.accepted
      ? { severity: "ok" as const, iconLabel: "Accepted answer" }
      : { icon: MessageSquare, iconLabel: "Reply" }),
    title: <ReplyByline reply={top} />,
    detail: (
      <ReplyThread
        top={top}
        childReplies={childrenByParent.get(top.id) ?? []}
        editingId={editingId}
        setEditingId={setEditingId}
        replying={replyParentId === top.id}
        setReplying={(replying) => {
          setReplyParentId(replying ? top.id : undefined);
        }}
        actions={{ post, onPromote }}
      />
    ),
  }));

  return (
    <Section
      title="Replies"
      count={`${String(post.replyCount)} ${post.replyCount === 1 ? "reply" : "replies"}`}
    >
      {items.length === 0 ? (
        <State kind="empty">No replies yet.</State>
      ) : (
        <Timeline
          label={`Replies to ${post.identifier}`}
          items={items}
          groupByDay
        />
      )}
      <form
        className="ui-section-body forum-form"
        aria-label="Reply to the thread"
        onSubmit={(event) => {
          event.preventDefault();
          postReply.mutate({
            actor: currentActor(),
            id: post.id,
            body: replyDraft.text,
            attachmentIds: replyDraft.attachments,
          });
        }}
      >
        <Field label="Reply text" id="forum-main-reply">
          {(control) => (
            <MarkdownEditor
              id={control.id}
              label="Reply text"
              required
              placeholder="Write a reply…"
              value={replyDraft.text}
              onChange={replyDraft.setText}
              onAttachments={replyDraft.addAttachments}
            />
          )}
        </Field>
        {postReply.error !== null && <ErrorNotice error={postReply.error} />}
        <FormActions submit="Post reply" pending={postReply.isPending} />
      </form>
    </Section>
  );
}
