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
import type { ForumEmoji } from "#shared/forum.ts";
import { api } from "#client/data/api.ts";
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
  const [body, setBody] = useState(reply.body);
  const [attachmentIds, setAttachmentIds] = useState<string[]>([]);
  const refresh = useRefreshForum();
  const update = useMutation({
    mutationFn: () =>
      api.forum.updateReply.mutate({
        actor: currentActor(),
        replyId: reply.id,
        body,
        attachmentIds,
      }),
    onSuccess: async () => {
      await refresh();
      onDone();
    },
  });
  return (
    <form
      className="forum-form"
      onSubmit={(event) => {
        event.preventDefault();
        update.mutate();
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
      <div className="forum-inline-actions">
        <Button onClick={onDone}>Cancel</Button>
        <Button type="submit" variant="primary" disabled={update.isPending}>
          {update.isPending ? "Saving…" : "Save reply"}
        </Button>
      </div>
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
  const [body, setBody] = useState("");
  const [attachmentIds, setAttachmentIds] = useState<string[]>([]);
  const refresh = useRefreshForum();
  const send = useMutation({
    mutationFn: () =>
      api.forum.reply.mutate({
        actor: currentActor(),
        id: postId,
        parentReplyId,
        body,
        attachmentIds,
      }),
    onSuccess: async () => {
      await refresh();
      onClose();
    },
  });
  return (
    <form
      className="forum-form forum-nested-composer"
      onSubmit={(event) => {
        event.preventDefault();
        send.mutate();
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
      <div className="forum-inline-actions">
        <Button onClick={onClose}>Cancel</Button>
        <Button type="submit" variant="primary" disabled={send.isPending}>
          {send.isPending ? "Posting…" : "Post sub-reply"}
        </Button>
      </div>
    </form>
  );
}

type ReplyActions = {
  post: PostDetail;
  writable: boolean;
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
  const { post, writable, onStartEdit, onReplyTo, onPromote } = actions;
  const refresh = useRefreshForum();
  const vote = useMutation({
    mutationFn: () =>
      api.forum.vote.mutate({
        actor: currentActor(),
        replyId: reply.id,
        remove: reply.viewerVoted,
      }),
    onSuccess: () => refresh(),
  });
  const react = useMutation({
    mutationFn: ({ emoji, remove }: { emoji: ForumEmoji; remove: boolean }) =>
      api.forum.react.mutate({
        actor: currentActor(),
        replyId: reply.id,
        emoji,
        remove,
      }),
    onSuccess: () => refresh(),
  });
  const accept = useMutation({
    mutationFn: () =>
      api.forum.acceptReply.mutate({
        actor: currentActor(),
        id: post.id,
        replyId: reply.accepted ? null : reply.id,
      }),
    onSuccess: () => refresh(),
  });
  const remove = useMutation({
    mutationFn: () =>
      api.forum.deleteReply.mutate({
        actor: currentActor(),
        replyId: reply.id,
      }),
    onSuccess: () => refresh(),
  });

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
              disabled={!writable || vote.isPending}
              onToggle={() => {
                vote.mutate();
              }}
            />
            <EmojiReactionBar
              reactions={reply.reactions}
              writable={writable}
              disabled={react.isPending}
              onToggle={(emoji, shouldRemove) => {
                react.mutate({ emoji, remove: shouldRemove });
              }}
            />
            {writable && (
              <>
                <Button onClick={onReplyTo}>
                  <CornerDownRight aria-hidden="true" />
                  Reply
                </Button>
                {post.kind === "question" && (
                  <Button
                    disabled={accept.isPending}
                    onClick={() => {
                      accept.mutate();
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
                      remove.mutate();
                    }}
                  >
                    Delete
                  </MenuItem>
                </Menu>
              </>
            )}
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
          {actions.writable && replying && (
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
  writable,
  onPromote,
}: {
  post: PostDetail;
  writable: boolean;
  onPromote: (target: PromoteTarget) => void;
}) {
  const [editingId, setEditingId] = useState<string>();
  const [replyParentId, setReplyParentId] = useState<string>();
  const refresh = useRefreshForum();
  const replyDraft = useDraft(`forum:reply:${post.id}`, "", {
    kind: "forum-reply",
    subject: post.id,
    saved: () => false,
    recheck: () => refresh(),
  });

  const postReply = useMutation({
    mutationFn: () =>
      api.forum.reply.mutate({
        actor: currentActor(),
        id: post.id,
        body: replyDraft.text,
        attachmentIds: replyDraft.attachments,
      }),
    onSuccess: async () => {
      replyDraft.reset();
      await refresh();
    },
  });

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
        actions={{ post, writable, onPromote }}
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
      {writable && (
        <form
          className="forum-composer"
          aria-label="Reply to the thread"
          onSubmit={(event) => {
            event.preventDefault();
            postReply.mutate();
          }}
        >
          <div className="forum-composer-fields">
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
          </div>
          {postReply.error !== null && <ErrorNotice error={postReply.error} />}
          <FormActions submit="Post reply" pending={postReply.isPending} />
        </form>
      )}
    </Section>
  );
}
