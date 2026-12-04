import { IssueAttachments } from "./issue-attachments.tsx";
import { IssueDescription } from "./issue-description.tsx";
import { IssueTimeline, eventItems } from "./issue-timeline.tsx";
import { IssueProperties } from "./issue-properties.tsx";
import { IssueRelations } from "./issue-relations.tsx";
import { IssueForumThreads } from "./issue-forum-threads.tsx";
import { useCallback, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Link,
  useLocation,
  useNavigate,
  useViewTransitionState,
} from "react-router";
import { Archive, ArchiveRestore, ArrowUpRight, History } from "lucide-react";
import {
  api,
  queryClient,
  type BootstrapData,
  type IssueDetailData,
} from "#client/data/api.ts";
import { eventsKey, issueKey } from "#client/data/cache.ts";
import { addComment } from "#client/data/detail-mutations.ts";
import { currentActor } from "#client/data/identity.ts";
import { commentWasSaved } from "#client/data/pending-drafts.ts";
import { useDraft } from "#client/data/use-draft.ts";
import { deleteIssue, editIssue } from "#client/data/mutations.ts";
import { ErrorNotice } from "#client/ui/ui.tsx";
import {
  Banner,
  Button,
  Dialog,
  DialogClose,
  IconButton,
  isComposing,
  Section,
  Timeline,
} from "@shepherdjerred/console-ui";
import { MarkdownEditor } from "#client/ui/markdown.tsx";
import { useIssue } from "./issue-query.ts";
import { RemoteEditNotice } from "#client/live/presence.tsx";
import { recentIssues } from "#client/shell/recent-issues.ts";
import { SubIssues } from "#client/hierarchy/sub-issues.tsx";
import { DetailSkeleton } from "#client/ui/skeleton.tsx";
import { useViewTransitions } from "#client/feedback/motion.ts";

/**
 * A peek is what morphs into the issue page when it is opened in full, and
 * back out of it on Back; the page names its own title in CSS.
 */
function usePeekMorph(identifier: string, peek: boolean) {
  const path = `/issues/${identifier}`;
  const moving = useViewTransitionState(path);
  const { pathname } = useLocation();
  return peek && moving && pathname !== path;
}

export function IssueDetail({
  identifier,
  bootstrap,
  peek = false,
  close,
}: {
  identifier: string;
  bootstrap: BootstrapData;
  peek?: boolean;
  close?: () => void;
}) {
  const query = useIssue(identifier);
  if (query.error !== null) {
    return <ErrorNotice error={query.error} />;
  }
  if (query.data === undefined) {
    return <DetailSkeleton identifier={identifier} peek={peek} />;
  }
  return (
    <IssueContent
      key={identifier}
      issue={query.data}
      bootstrap={bootstrap}
      peek={peek}
      {...(close === undefined ? {} : { close })}
    />
  );
}

/**
 * The title as a growing text field, in an `<h2>`: the header bar holds the
 * page's `<h1>` (the identifier, read with this title), and the peek's
 * dialog names itself. An undo, a conflict or another session can change
 * the title underneath; text being typed stays, and the new title lands
 * under it.
 */
function IssueTitle({
  issue,
  disabled,
}: {
  issue: IssueDetailData;
  disabled: boolean;
}) {
  const [title, setTitle] = useState(issue.title);
  const [savedTitle, setSavedTitle] = useState(issue.title);
  const [typingTitle, setTypingTitle] = useState(false);
  if (issue.title !== savedTitle) {
    setSavedTitle(issue.title);
    if (!typingTitle || title === savedTitle) {
      setTitle(issue.title);
    }
  }
  return (
    <h2 className="detail-title-heading">
      <textarea
        className="detail-title"
        rows={1}
        aria-label="Issue title"
        value={title}
        disabled={disabled}
        onChange={(e) => {
          setTitle(e.target.value);
        }}
        onFocus={() => {
          setTypingTitle(true);
        }}
        onBlur={() => {
          setTypingTitle(false);
          if (title.trim() === "") {
            setTitle(issue.title);
          } else if (title !== issue.title) {
            void editIssue(issue.identifier, { kind: "title", title });
          }
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            // That Enter may be confirming an IME conversion instead.
            if (!isComposing(e.nativeEvent)) e.currentTarget.blur();
          }
          // Escape takes back an unsaved title before it closes anything.
          if (e.key === "Escape" && title !== issue.title) {
            e.preventDefault();
            e.stopPropagation();
            setTitle(issue.title);
          }
        }}
      />
    </h2>
  );
}

/** The team, the parent and the issue, then its page actions. */
function DetailToolbar({
  issue,
  bootstrap,
  peek,
  showHistory,
}: {
  issue: IssueDetailData;
  bootstrap: BootstrapData;
  peek: boolean;
  showHistory: () => void;
}) {
  const viewTransition = useViewTransitions();
  const archived = issue.archivedAt !== null;
  return (
    <header className="detail-toolbar">
      <nav className="detail-breadcrumb" aria-label="Breadcrumb">
        <span>{issue.team.name}</span>
        <span className="muted" aria-hidden="true">
          /
        </span>
        {issue.parent !== null && (
          <>
            <Link
              className="identifier parent-crumb"
              to={`/issues/${issue.parent.identifier}`}
              title={issue.parent.title}
            >
              {issue.parent.identifier}
            </Link>
            <span className="muted" aria-hidden="true">
              /
            </span>
          </>
        )}
        <span className="identifier" aria-current="page">
          {issue.identifier}
        </span>
      </nav>
      <RemoteEditNotice
        identifier={issue.identifier}
        actors={bootstrap.actors}
      />
      <span className="spacer" />
      {peek && (
        <Link
          className="ui-icon-btn"
          aria-label="Open full issue"
          to={`/issues/${issue.identifier}`}
          viewTransition={viewTransition}
        >
          <ArrowUpRight aria-hidden="true" />
        </Link>
      )}
      <IconButton icon={History} label="Edit history" onClick={showHistory} />
      <IconButton
        icon={archived ? ArchiveRestore : Archive}
        label={archived ? "Unarchive issue" : "Archive issue"}
        disabled={!bootstrap.writesEnabled}
        onClick={() => {
          void editIssue(issue.identifier, {
            kind: "archive",
            archived: !archived,
          });
        }}
      />
    </header>
  );
}

/** Comments and changes, then the comment box. */
function ActivitySection({
  issue,
  disabled,
}: {
  issue: IssueDetailData;
  disabled: boolean;
}) {
  const { identifier } = issue;
  const events = useQuery({
    queryKey: eventsKey(identifier),
    queryFn: () => api.issues.activity.query({ identifier, limit: 100 }),
  });
  const history = events.data;
  const comment = useDraft(`comment:${identifier}`, "", {
    kind: "comment",
    subject: identifier,
    saved:
      history === undefined
        ? undefined
        : (pending) =>
            commentWasSaved(pending, {
              actorKey: currentActor().key,
              comments: issue.comments,
              events: history,
            }),
    recheck: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: issueKey(identifier) }),
        queryClient.invalidateQueries({ queryKey: eventsKey(identifier) }),
      ]),
    notice: "Restored your unsent comment",
  });
  // The comment joins the timeline at once; a refusal hands the text back.
  const postComment = () =>
    comment.send(({ text, attachments }) =>
      addComment(identifier, text, attachments),
    );
  return (
    <Section
      title="Activity"
      count={`${String(issue.comments.length)} ${issue.comments.length === 1 ? "comment" : "comments"}`}
    >
      {events.error !== null && <ErrorNotice error={events.error} />}
      <IssueTimeline
        issue={issue}
        events={events.data ?? []}
        disabled={disabled}
      />
      <form
        className="ui-section-body comment-form"
        onSubmit={(e) => {
          e.preventDefault();
          void postComment();
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            e.currentTarget.requestSubmit();
          }
        }}
      >
        <MarkdownEditor
          value={comment.text}
          onChange={comment.setText}
          onAttachments={comment.addAttachments}
          placeholder="Leave a comment…"
          label="Comment"
          required
        />
        <div className="detail-actions">
          <Button
            type="submit"
            variant="primary"
            disabled={disabled || comment.text.trim() === ""}
          >
            Comment
          </Button>
        </div>
      </form>
    </Section>
  );
}

/** Every change to the issue with what it changed, newest last. */
function HistoryDialog({
  identifier,
  open,
  onOpenChange,
}: {
  identifier: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const events = useQuery({
    queryKey: eventsKey(identifier),
    queryFn: () => api.issues.activity.query({ identifier, limit: 100 }),
    enabled: open,
  });
  return (
    <Dialog
      title={`History · ${identifier}`}
      open={open}
      onOpenChange={onOpenChange}
      size="lg"
    >
      {events.data !== undefined && (
        <Timeline
          label={`Changes to ${identifier}`}
          items={eventItems(events.data, true)}
          emptyMessage="No activity yet. Changes will appear here as work moves forward."
        />
      )}
    </Dialog>
  );
}

function IssueContent({
  issue,
  bootstrap,
  peek,
  close,
}: {
  issue: IssueDetailData;
  bootstrap: BootstrapData;
  peek: boolean;
  close?: () => void;
}) {
  const navigate = useNavigate();
  const { identifier } = issue;
  const morph = usePeekMorph(identifier, peek);
  const [showHistory, setHistory] = useState(false);
  const [deleting, setDeleting] = useState(false);
  function confirmDelete() {
    setDeleting(false);
    deleteIssue(identifier);
    if (peek) {
      close?.();
    } else {
      void navigate("/issues", { replace: true });
    }
  }
  const disabled = !bootstrap.writesEnabled;
  // Opening an issue puts it first among the palette's recent issues.
  // Remembered once per opening, not on every title edit.
  const openedTitle = useRef(issue.title);
  const remember = useCallback(
    (element: HTMLElement | null) => {
      if (element !== null) {
        recentIssues.remember({ identifier, title: openedTitle.current });
      }
    },
    [identifier],
  );
  return (
    <article
      className={`issue-detail ${peek ? "is-peek" : ""}`}
      ref={remember}
      data-detail-issue={identifier}
      data-vt-subject={morph ? "" : undefined}
    >
      <DetailToolbar
        issue={issue}
        bootstrap={bootstrap}
        peek={peek}
        showHistory={() => {
          setHistory(true);
        }}
      />
      {issue.archivedAt !== null && (
        <Banner severity="info" label="Archived">
          This issue is archived.
        </Banner>
      )}
      <div className="detail-grid">
        <div className="issue-main">
          <div className="detail-head">
            <IssueTitle issue={issue} disabled={disabled} />
            <IssueDescription issue={issue} disabled={disabled} />
          </div>
          <IssueAttachments files={issue.attachments} />
          <SubIssues issue={issue} bootstrap={bootstrap} disabled={disabled} />
          <IssueRelations issue={issue} disabled={disabled} />
          {bootstrap.forumEnabled && (
            <IssueForumThreads issue={issue} disabled={disabled} />
          )}
          <ActivitySection issue={issue} disabled={disabled} />
        </div>
        <IssueProperties
          issue={issue}
          bootstrap={bootstrap}
          disabled={disabled}
          onDelete={() => {
            setDeleting(true);
          }}
        />
      </div>
      <HistoryDialog
        identifier={identifier}
        open={showHistory}
        onOpenChange={setHistory}
      />
      <Dialog
        title="Delete this issue?"
        size="sm"
        open={deleting}
        onOpenChange={setDeleting}
        description="The issue and comments will be removed. Their audit history and attachments remain available."
        actions={
          <>
            <DialogClose render={<Button />}>Cancel</DialogClose>
            <Button variant="danger" onClick={confirmDelete}>
              Delete {issue.identifier}
            </Button>
          </>
        }
      />
    </article>
  );
}
