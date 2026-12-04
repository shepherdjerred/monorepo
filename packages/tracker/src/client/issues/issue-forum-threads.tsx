import { useId, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import { Trash2 } from "lucide-react";
import { ForumPostIdOrIdentifierSchema } from "#shared/forum.ts";
import { api, queryClient, type IssueDetailData } from "#client/data/api.ts";
import { eventsKey, issueKey } from "#client/data/cache.ts";
import { currentActor } from "#client/data/identity.ts";
import { useViewTransitions } from "#client/feedback/motion.ts";
import { ErrorNotice } from "#client/ui/ui.tsx";
import {
  Button,
  ButtonLink,
  Chip,
  Dialog,
  DialogClose,
  Field,
  IconButton,
  Section,
  State,
} from "@shepherdjerred/console-ui";
import { notify, notifyError } from "#client/ui/toast.ts";

type LinkedThread = IssueDetailData["forumThreads"][number];

function threadBadgeText(thread: LinkedThread): string {
  if (thread.state === "resolved") return "resolved";
  if (thread.expired) return "expired";
  return thread.kind === "question" && thread.answered
    ? "✓ Answered"
    : "active";
}

function refreshIssueAndForum(issueIdentifier: string) {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: issueKey(issueIdentifier) }),
    queryClient.invalidateQueries({ queryKey: eventsKey(issueIdentifier) }),
    queryClient.invalidateQueries({ queryKey: ["forum"] }),
  ]);
}

function LinkThreadModal({
  open,
  onClose,
  issueIdentifier,
  linkedIds,
}: {
  open: boolean;
  onClose: () => void;
  issueIdentifier: string;
  linkedIds: ReadonlySet<string>;
}) {
  const formId = useId();
  const [target, setTarget] = useState("");
  const trimmed = target.trim();
  const validRef = ForumPostIdOrIdentifierSchema.safeParse(trimmed).success;
  const search = useQuery({
    queryKey: ["forum", "link-search", trimmed],
    queryFn: () => api.forum.search.query({ query: trimmed, limit: 8 }),
    enabled: open && trimmed.length > 0,
  });
  const link = useMutation({
    mutationFn: (reference: string) =>
      api.forum.linkIssue.mutate({
        actor: currentActor(),
        id: reference,
        issueIdentifier,
      }),
    onSuccess: async (post) => {
      await refreshIssueAndForum(issueIdentifier);
      notify(`Linked ${post.identifier}`);
      setTarget("");
      onClose();
    },
  });
  const matches = (search.data?.items ?? []).filter(
    (item) => !linkedIds.has(item.id),
  );
  return (
    <Dialog
      title="Link forum thread"
      open={open}
      onOpenChange={(next) => {
        if (!next) {
          onClose();
        }
      }}
      size="lg"
      actions={
        <>
          <DialogClose render={<Button />}>Cancel</DialogClose>
          <Button
            type="submit"
            form={formId}
            variant="primary"
            disabled={link.isPending || !validRef}
          >
            {link.isPending ? "Linking…" : "Link thread"}
          </Button>
        </>
      }
    >
      <form
        id={formId}
        className="detail-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (validRef) {
            link.mutate(trimmed);
          }
        }}
      >
        <Field label="Forum thread" id="link-forum-thread-input">
          {(control) => (
            <input
              {...control}
              value={target}
              placeholder="FM-12 or search threads…"
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
              onChange={(event) => {
                setTarget(event.target.value);
                if (link.error !== null) {
                  link.reset();
                }
              }}
            />
          )}
        </Field>
        {matches.length > 0 && (
          <ul className="detail-rows" aria-label="Matching threads">
            {matches.map((item) => (
              <li key={item.id}>
                <button
                  type="button"
                  className="detail-row detail-row-pick"
                  disabled={link.isPending}
                  onClick={() => {
                    link.mutate(item.identifier);
                  }}
                >
                  <span className="identifier">{item.identifier}</span>
                  <Chip>{item.kind}</Chip>
                  <span className="detail-row-title">{item.title}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
        {search.error !== null && <ErrorNotice error={search.error} />}
        {link.error !== null && <ErrorNotice error={link.error} />}
      </form>
    </Dialog>
  );
}

export function IssueForumThreads({
  issue,
  disabled,
}: {
  issue: IssueDetailData;
  disabled: boolean;
}) {
  const [linking, setLinking] = useState(false);
  const viewTransition = useViewTransitions();
  const unlink = useMutation({
    mutationFn: (threadIdentifier: string) =>
      api.forum.unlinkIssue.mutate({
        actor: currentActor(),
        id: threadIdentifier,
        issueIdentifier: issue.identifier,
      }),
    onSuccess: async (post) => {
      await refreshIssueAndForum(issue.identifier);
      notify(`Unlinked ${post.identifier}`);
    },
    onError: (error) => {
      notifyError(
        error instanceof Error ? error.message : "Failed to unlink thread",
      );
    },
  });
  const linkedIds = new Set(issue.forumThreads.map((thread) => thread.id));
  const threads = issue.forumThreads;
  return (
    <Section
      title="Forum threads"
      {...(threads.length === 0 ? {} : { count: threads.length })}
      actions={
        <>
          {!disabled && (
            <ButtonLink
              render={
                <Link
                  to={`/forum?compose=1&issue=${encodeURIComponent(issue.identifier)}`}
                />
              }
            >
              Start thread
            </ButtonLink>
          )}
          <Button
            disabled={disabled}
            onClick={() => {
              setLinking(true);
            }}
          >
            + Link thread
          </Button>
        </>
      }
    >
      {threads.length === 0 ? (
        <State kind="empty">No linked forum threads</State>
      ) : (
        <ul className="detail-rows" aria-label="Forum threads">
          {threads.map((thread) => (
            <li className="detail-row" key={thread.id}>
              <span className="ui-chips">
                <Chip>{thread.kind}</Chip>
                <Chip {...(thread.answered ? { severity: "ok" as const } : {})}>
                  {threadBadgeText(thread)}
                </Chip>
              </span>
              <Link
                className="detail-row-title"
                to={`/forum/${thread.identifier}`}
                viewTransition={viewTransition}
              >
                <span className="identifier">{thread.identifier}</span>{" "}
                {thread.title}
              </Link>
              <span className="ui-muted">
                {thread.replyCount}{" "}
                {thread.replyCount === 1 ? "reply" : "replies"}
              </span>
              <IconButton
                icon={Trash2}
                label={`Remove link to ${thread.identifier}`}
                disabled={disabled || unlink.isPending}
                onClick={() => {
                  unlink.mutate(thread.identifier);
                }}
              />
            </li>
          ))}
        </ul>
      )}
      <LinkThreadModal
        open={linking}
        onClose={() => {
          setLinking(false);
        }}
        issueIdentifier={issue.identifier}
        linkedIds={linkedIds}
      />
    </Section>
  );
}
