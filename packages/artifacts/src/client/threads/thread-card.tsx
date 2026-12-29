import { USER_CONTENT } from "@shepherdjerred/console-ui/user-content.ts";
import { Chip } from "@shepherdjerred/console-ui";
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  RotateCcwIcon,
  SendIcon,
} from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { remarkEntityLinks } from "./remark-entity-links.ts";
import { REPLY_EVENT } from "./reply-event.ts";
import type {
  ThreadComment,
  ThreadView,
} from "@shepherdjerred/artifacts/procedures";
import {
  useDeleteComment,
  useEditComment,
  useRedeliver,
  useReply,
  useSetResolved,
} from "#client/data/mutations.ts";
import { deliveryChip, isEditable } from "#client/lib/delivery.ts";
import { formatAge } from "#client/lib/format.ts";
import { anchorLabel, isOtherVersion } from "#client/lib/pins.ts";
import { Composer } from "./composer.tsx";

export type CollapseSignal = {
  readonly collapsed: boolean;
  readonly seq: number;
};

function safeExternalHref(href: string | undefined): string | null {
  if (href === undefined) return null;
  try {
    const url = new URL(href);
    return url.protocol === "http:" || url.protocol === "https:"
      ? url.href
      : null;
  } catch {
    return null;
  }
}

function CommentMarkdownLink({
  href,
  children,
}: {
  readonly href?: string | undefined;
  readonly children?: ReactNode;
}): React.JSX.Element {
  const safe = safeExternalHref(href);
  return safe === null ? (
    <span>{children}</span>
  ) : (
    <a href={safe} target="_blank" rel="noreferrer noopener">
      {children}
    </a>
  );
}

const COMMENT_MARKDOWN_COMPONENTS = { a: CommentMarkdownLink };
const COMMENT_REMARK_PLUGINS = [remarkGfm, remarkEntityLinks];

/** Re-renders each second while `until` is in the future, so edit windows close on screen. */
function useNow(running: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => {
      setNow(Date.now());
    }, 1000);
    return () => {
      clearInterval(timer);
    };
  }, [running]);
  return now;
}

function CommentRow({
  comment,
  thread,
  currentVersion,
  now,
}: {
  readonly comment: ThreadComment;
  readonly thread: ThreadView;
  readonly currentVersion: number | null;
  readonly now: number;
}): React.JSX.Element {
  const [editing, setEditing] = useState(false);
  const edit = useEditComment();
  const remove = useDeleteComment();
  const redeliver = useRedeliver();
  const chip = deliveryChip(comment, thread, currentVersion);
  const editable = isEditable(comment, now);
  const human = comment.author.kind === "human";

  const closeEdit = (): void => {
    setEditing(false);
  };

  return (
    <li className="ar-comment" data-author={comment.author.kind}>
      <div className="ar-comment-head">
        <strong>{comment.author.name}</strong>
        <time dateTime={comment.createdAt}>{formatAge(comment.createdAt)}</time>
        {human ? null : <Chip>agent</Chip>}
      </div>
      {editing ? (
        <Composer
          label="Edit comment"
          submitLabel="Save"
          initial={comment.body}
          autoFocus
          pending={edit.isPending}
          onSubmit={(body) => {
            edit.mutate(
              { commentId: comment.id, body },
              { onSuccess: closeEdit },
            );
          }}
          onCancel={closeEdit}
        />
      ) : (
        <div className="ar-comment-body" {...USER_CONTENT}>
          <ReactMarkdown
            remarkPlugins={COMMENT_REMARK_PLUGINS}
            components={COMMENT_MARKDOWN_COMPONENTS}
          >
            {comment.body}
          </ReactMarkdown>
        </div>
      )}
      {chip === null && !editable ? null : (
        <div className="ar-comment-foot">
          {chip === null ? null : (
            <span
              className="ar-chip"
              data-tone={chip.tone}
              data-testid="delivery-chip"
            >
              {chip.label}
            </span>
          )}
          {chip?.canRedeliver === true ? (
            <button
              type="button"
              className="ar-link-button"
              disabled={redeliver.isPending}
              onClick={() => {
                redeliver.mutate({ commentId: comment.id });
              }}
            >
              <SendIcon aria-hidden="true" />
              Redeliver
            </button>
          ) : null}
          {editable && !editing ? (
            <>
              <button
                type="button"
                className="ar-link-button"
                onClick={() => {
                  setEditing(true);
                }}
              >
                Edit
              </button>
              <button
                type="button"
                className="ar-link-button"
                disabled={remove.isPending}
                onClick={() => {
                  remove.mutate({ commentId: comment.id });
                }}
              >
                Delete
              </button>
            </>
          ) : null}
        </div>
      )}
    </li>
  );
}

/** A "Reply" link that opens the reply box; `R` on the selected thread opens it too. */
function ReplyBox({
  threadId,
  selected,
}: {
  readonly threadId: string;
  readonly selected: boolean;
}): React.JSX.Element {
  const reply = useReply();
  const [replying, setReplying] = useState(false);

  useEffect(() => {
    const onReply = (event: Event): void => {
      if (event instanceof CustomEvent && event.detail === threadId)
        setReplying(true);
    };
    document.addEventListener(REPLY_EVENT, onReply);
    return () => {
      document.removeEventListener(REPLY_EVENT, onReply);
    };
  }, [threadId]);

  if (!replying)
    return (
      <button
        type="button"
        className="ar-reply-toggle"
        aria-keyshortcuts={selected ? "R" : undefined}
        onClick={() => {
          setReplying(true);
        }}
      >
        Reply
      </button>
    );
  const closeReply = (): void => {
    setReplying(false);
  };
  return (
    <Composer
      label="Reply"
      submitLabel="Send reply"
      textareaId={`reply-${threadId}`}
      autoFocus
      pending={reply.isPending}
      onSubmit={(body) => {
        reply.mutate({ threadId, body }, { onSuccess: closeReply });
      }}
      onCancel={closeReply}
    />
  );
}

function ThreadVersionTag({
  versionNumber,
  stale,
  onViewVersion,
}: {
  readonly versionNumber: number | null;
  readonly stale: boolean;
  readonly onViewVersion?: ((number: number) => void) | undefined;
}): React.JSX.Element | null {
  if (!stale || versionNumber === null) return null;
  return (
    <>
      <span data-testid="on-version">
        <Chip>on v{versionNumber}</Chip>
      </span>
      {onViewVersion === undefined ? null : (
        <button
          type="button"
          className="ar-link-button"
          onClick={() => {
            onViewVersion(versionNumber);
          }}
        >
          View on v{versionNumber}
        </button>
      )}
    </>
  );
}

function ThreadPreview({
  comments,
}: {
  readonly comments: readonly ThreadComment[];
}): React.JSX.Element {
  const firstBody = comments[0]?.body.replaceAll(/\s+/gu, " ").trim() ?? "";
  const replyCount = Math.max(0, comments.length - 1);
  return (
    <div className="ar-thread-preview">
      <span className="ar-thread-preview-text">{firstBody}</span>
      {replyCount > 0 ? (
        <span className="ar-thread-preview-count">
          {replyCount} {replyCount === 1 ? "reply" : "replies"}
        </span>
      ) : null}
    </div>
  );
}

function useThreadCollapsed(
  initiallyCollapsed: boolean,
  selected: boolean,
  collapseSignal: CollapseSignal | undefined,
): readonly [boolean, () => void] {
  const [collapsed, setCollapsed] = useState(initiallyCollapsed);
  const [prevSelected, setPrevSelected] = useState(selected);
  const [prevCollapseSeq, setPrevCollapseSeq] = useState(
    collapseSignal?.seq ?? 0,
  );

  if (selected !== prevSelected) {
    setPrevSelected(selected);
    if (selected) setCollapsed(false);
  }

  if (collapseSignal !== undefined && collapseSignal.seq !== prevCollapseSeq) {
    setPrevCollapseSeq(collapseSignal.seq);
    setCollapsed(collapseSignal.collapsed);
  }

  return [
    collapsed,
    () => {
      setCollapsed((value) => !value);
    },
  ];
}

/** One thread: its comments with delivery chips, a reply box, resolve and reopen. */
export function ThreadCard({
  thread,
  index,
  selected,
  currentVersion,
  viewedVersion = currentVersion,
  context = null,
  collapseSignal,
  onSelect,
  onViewVersion,
}: {
  readonly thread: ThreadView;
  /** Where the thread is when the list mixes several places (an artifact's title). */
  readonly context?: string | null;
  readonly index: number | null;
  readonly selected: boolean;
  readonly currentVersion: number | null;
  /** The version on screen; threads opened on another one say so. Defaults to `currentVersion`. */
  readonly viewedVersion?: number | null;
  readonly collapseSignal?: CollapseSignal | undefined;
  readonly onSelect: (threadId: string) => void;
  readonly onViewVersion?: ((number: number) => void) | undefined;
}): React.JSX.Element {
  const resolve = useSetResolved();
  const open = thread.state === "open";
  const [collapsed, toggleCollapsed] = useThreadCollapsed(
    thread.state === "resolved",
    selected,
    collapseSignal,
  );

  const anyEditable = thread.comments.some(
    (c) => c.editableUntil !== null && c.delivery?.state === "queued",
  );
  const now = useNow(anyEditable);
  const stale = isOtherVersion(thread.versionNumber, viewedVersion);
  const ChevronIcon = collapsed ? ChevronRightIcon : ChevronDownIcon;
  const ResolveIcon = open ? CheckIcon : RotateCcwIcon;

  return (
    <li
      className="ar-thread"
      id={`thread-${thread.id}`}
      data-selected={selected}
      data-state={thread.state}
      data-collapsed={collapsed}
      data-testid="thread"
    >
      <div className="ar-thread-head">
        <button
          type="button"
          className="ar-thread-toggle"
          aria-expanded={!collapsed}
          aria-label={collapsed ? "Expand thread" : "Collapse thread"}
          title={collapsed ? "Expand thread" : "Collapse thread"}
          onClick={toggleCollapsed}
        >
          <ChevronIcon aria-hidden="true" size={14} />
        </button>
        <button
          type="button"
          className="ar-thread-title"
          aria-pressed={selected}
          onClick={() => {
            onSelect(thread.id);
          }}
        >
          {index === null ? null : (
            <span className="ar-pin-badge" data-hollow={stale}>
              {index}
            </span>
          )}
          <span>
            {context === null ? "" : `${context} · `}
            {anchorLabel(thread.anchor)}
          </span>
        </button>
        <ThreadVersionTag
          versionNumber={thread.versionNumber}
          stale={stale}
          onViewVersion={onViewVersion}
        />
        {open ? null : <Chip>resolved</Chip>}
        <span className="ar-grow" />
        <button
          type="button"
          className="ar-link-button"
          disabled={resolve.isPending}
          aria-keyshortcuts={selected ? "E" : undefined}
          onClick={() => {
            resolve.mutate({ threadId: thread.id, resolved: open });
          }}
        >
          <ResolveIcon aria-hidden="true" />
          {open ? "Resolve" : "Reopen"}
        </button>
      </div>
      {collapsed ? (
        <ThreadPreview comments={thread.comments} />
      ) : (
        <>
          {thread.anchor.type === "text" ? (
            <blockquote className="ar-thread-quote" data-testid="thread-quote">
              {thread.anchor.quote}
            </blockquote>
          ) : null}
          <ul className="ar-comments">
            {thread.comments.map((comment) => (
              <CommentRow
                key={comment.id}
                comment={comment}
                thread={thread}
                currentVersion={currentVersion}
                now={now}
              />
            ))}
          </ul>
          {open ? <ReplyBox threadId={thread.id} selected={selected} /> : null}
        </>
      )}
    </li>
  );
}
