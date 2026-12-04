import { useMutation } from "@tanstack/react-query";
import { Link } from "react-router";
import { Clock } from "lucide-react";
import { Button, Chip, Section } from "@shepherdjerred/console-ui";
import { api } from "#client/data/api.ts";
import { currentActor, useCurrentActor } from "#client/data/identity.ts";
import { useViewTransitions } from "#client/feedback/motion.ts";
import { RelativeTime } from "#client/ui/time.tsx";
import { notify, notifyError } from "#client/ui/toast.ts";
import { useRefreshForum, type Post } from "./data.ts";
import { ForumPinnedChip } from "./forum-chips.tsx";
import { OwnerChip, ScopeChips, UnreadMark } from "./forum-row.tsx";

/** Open notices lead the feed: who owns each, its scopes and expiry. */
export function ActiveNoticesStrip({
  notices,
  writable,
  focused,
  onFocusRow,
}: {
  notices: readonly Post[];
  writable: boolean;
  focused: string | undefined;
  onFocusRow: (identifier: string) => void;
}) {
  const actor = useCurrentActor();
  const refresh = useRefreshForum();
  const viewTransition = useViewTransitions();
  const claim = useMutation({
    mutationFn: (id: string) =>
      api.forum.claim.mutate({ actor: currentActor(), id }),
    onSuccess: async (updated) => {
      await refresh();
      notify(`Claimed ${updated.identifier}`);
    },
    onError: (error) => {
      notifyError(
        error instanceof Error ? error.message : "Failed to claim notice",
      );
    },
  });

  if (notices.length === 0) {
    return null;
  }

  return (
    <Section title="Active notices" count={`${String(notices.length)} open`}>
      <ul className="forum-list" role="list" aria-label="Active notices">
        {notices.map((notice) => {
          const isMine = notice.owner?.key === actor.key;
          return (
            <li
              key={notice.id}
              className="forum-row"
              data-focused={focused === notice.identifier ? "" : undefined}
            >
              <div className="forum-row-main">
                <div className="forum-row-top">
                  {notice.unread && <UnreadMark />}
                  <span className="identifier">{notice.identifier}</span>
                  <Link
                    to={`/forum/${notice.identifier}`}
                    viewTransition={viewTransition}
                    data-forum-row={notice.identifier}
                    aria-current={
                      focused === notice.identifier ? "true" : undefined
                    }
                    className="forum-row-title"
                    onFocus={() => {
                      onFocusRow(notice.identifier);
                    }}
                  >
                    {notice.title}
                  </Link>
                </div>
                <div className="ui-chips">
                  {notice.pinnedAt !== null && <ForumPinnedChip />}
                  <ScopeChips scopes={notice.scopes} />
                  {notice.expiresAt !== null && (
                    <Chip>
                      <Clock aria-hidden="true" />
                      <span>
                        Expires <RelativeTime value={notice.expiresAt} />
                      </span>
                    </Chip>
                  )}
                  {notice.owner === null ? (
                    <span className="ui-muted">Unclaimed</span>
                  ) : (
                    <OwnerChip owner={notice.owner} />
                  )}
                </div>
              </div>
              {writable && !isMine && (
                <div className="forum-row-stats">
                  <Button
                    disabled={claim.isPending}
                    aria-label={`Claim ${notice.identifier}`}
                    onClick={() => {
                      claim.mutate(notice.identifier);
                    }}
                  >
                    Claim
                  </Button>
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </Section>
  );
}
