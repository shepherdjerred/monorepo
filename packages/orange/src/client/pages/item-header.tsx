import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { hnItemUrl } from "@shepherdjerred/orange/shared/links.ts";
import type { StoryDetail } from "@shepherdjerred/orange/shared/types.ts";
import { RichText } from "@shepherdjerred/orange/client/components/rich-text.tsx";
import { UserBadge } from "@shepherdjerred/orange/client/components/user-badge.tsx";
import {
  ExternalStoryLinks,
  storyHref,
  type StoryLinkPrefs,
} from "@shepherdjerred/orange/client/components/story-links.tsx";
import { StoryTopics, TweetCard } from "./item-topics.tsx";
import {
  PollOptionsList,
  StoryModerationActions,
} from "./item/item-extras.tsx";
import {
  formatExactUnix,
  formatRelativeUnix,
} from "@shepherdjerred/orange/client/lib/time.ts";

async function shareStory(detail: StoryDetail): Promise<void> {
  const url = `${globalThis.location.origin}/item/${String(detail.id)}`;
  try {
    if (typeof navigator.share === "function") {
      await navigator.share({ title: detail.title, url });
      return;
    }
    await navigator.clipboard.writeText(url);
  } catch {
    // The share sheet was dismissed, or the clipboard is blocked.
  }
}

function CommentContextLinks(props: { readonly detail: StoryDetail }) {
  const { detail } = props;
  if (detail.itemType !== "comment") return null;
  return (
    <>
      {detail.parentId !== null && (
        <>
          <span aria-hidden="true">|</span>
          <Link to="/item/$id" params={{ id: String(detail.parentId) }}>
            parent
          </Link>
        </>
      )}
      {detail.storyId !== null && (
        <>
          <span aria-hidden="true">|</span>
          <Link
            to="/item/$id"
            params={{ id: String(detail.storyId) }}
            hash={`c-${String(detail.id)}`}
          >
            context
          </Link>
          <span aria-hidden="true">|</span>
          <span>on:</span>
          <Link
            to="/item/$id"
            params={{ id: String(detail.storyId) }}
            hash={`c-${String(detail.id)}`}
          >
            {detail.storyTitle ?? `Story #${String(detail.storyId)}`}
          </Link>
        </>
      )}
    </>
  );
}

function ItemMetaRow(props: {
  readonly detail: StoryDetail;
  readonly authenticated: boolean;
  readonly writesEnabled: boolean;
  readonly viewerKarma: number;
  readonly flagged: boolean;
  readonly linkPrefs: StoryLinkPrefs;
  readonly onToggleBookmark: () => void;
  readonly onToggleFavorite: () => void;
  readonly onToggleHide: () => void;
  readonly onToggleFlag: () => void;
  readonly onVouch: () => void;
}) {
  const { detail } = props;
  const isJob = detail.itemType === "job";
  const isComment = detail.itemType === "comment";

  return (
    <div className="hn-story-meta">
      {!isJob && !isComment && (
        <>
          <span>
            {detail.score} {detail.score === 1 ? "point" : "points"}
          </span>
          <span>by</span>
          <UserBadge
            username={detail.by}
            note={detail.authorNote}
            isOp
            authenticated={props.authenticated}
          />
        </>
      )}
      {isComment && (
        <UserBadge
          username={detail.by}
          note={detail.authorNote}
          authenticated={props.authenticated}
        />
      )}
      <span title={formatExactUnix(detail.time)}>
        {formatRelativeUnix(detail.time)}
      </span>
      <CommentContextLinks detail={detail} />
      {!isJob && !isComment && (
        <>
          <span aria-hidden="true">|</span>
          <span>
            {detail.descendants}{" "}
            {detail.descendants === 1 ? "comment" : "comments"}
          </span>
        </>
      )}

      {props.authenticated && (
        <>
          <span aria-hidden="true">|</span>
          <button type="button" onClick={props.onToggleBookmark}>
            {detail.bookmarked ? "saved" : "save"}
          </button>
          {props.writesEnabled && (
            <>
              <span aria-hidden="true">|</span>
              <button type="button" onClick={props.onToggleFavorite}>
                {detail.favorited ? "unfavorite" : "favorite"}
              </button>
            </>
          )}
        </>
      )}

      <StoryModerationActions
        detail={detail}
        authenticated={props.authenticated}
        writesEnabled={props.writesEnabled}
        viewerKarma={props.viewerKarma}
        flagged={props.flagged}
        onToggleHide={props.onToggleHide}
        onToggleFlag={props.onToggleFlag}
        onVouch={props.onVouch}
      />

      <ExternalStoryLinks story={detail} prefs={props.linkPrefs} hnLabel="hn" />
      <span aria-hidden="true">|</span>
      <button
        type="button"
        data-track="story-share"
        onClick={() => {
          void shareStory(detail);
        }}
      >
        share
      </button>
    </div>
  );
}

function TopReplyBox(props: {
  readonly itemId: number;
  readonly authenticated: boolean;
  readonly writesEnabled: boolean;
  readonly replyPending: boolean;
  readonly onSubmitReply: (text: string, onPosted: () => void) => void;
}) {
  const [replyText, setReplyText] = useState("");

  if (!props.authenticated || !props.writesEnabled) {
    return (
      <p className="hn-item-below hn-hint">
        <Link to="/login">Sign in</Link> to reply, vote, and see which comments
        are new, or{" "}
        <a
          href={hnItemUrl(props.itemId)}
          rel="noopener noreferrer"
          target="_blank"
        >
          reply on HN
        </a>
        .
      </p>
    );
  }

  return (
    <form
      className="hn-composer hn-item-below"
      onSubmit={(event) => {
        event.preventDefault();
        const trimmed = replyText.trim();
        if (trimmed.length === 0) return;
        props.onSubmitReply(trimmed, () => {
          setReplyText("");
        });
      }}
    >
      <label className="sr-only" htmlFor="hn-top-reply">
        Add a comment
      </label>
      <textarea
        id="hn-top-reply"
        rows={4}
        value={replyText}
        onChange={(e) => {
          setReplyText(e.target.value);
        }}
        placeholder="Add a comment…"
      />
      <div className="hn-form-actions">
        <button
          type="submit"
          className="hn-btn"
          disabled={props.replyPending || replyText.trim().length === 0}
        >
          {props.replyPending ? "Posting…" : "Add comment"}
        </button>
      </div>
    </form>
  );
}

export function ItemHeader(props: {
  readonly detail: StoryDetail;
  readonly authenticated: boolean;
  readonly writesEnabled: boolean;
  readonly viewerKarma: number;
  readonly flagged: boolean;
  readonly linkPrefs: StoryLinkPrefs;
  readonly openExternalInNewTab: boolean;
  readonly replyPending: boolean;
  readonly onVoteStory: () => void;
  readonly onVotePollOption: (optionId: number) => void;
  readonly onToggleBookmark: () => void;
  readonly onToggleFavorite: () => void;
  readonly onToggleHide: () => void;
  readonly onToggleFlag: () => void;
  readonly onVouch: () => void;
  readonly onSubmitReply: (text: string, onPosted: () => void) => void;
}) {
  const { detail } = props;
  const isJob = detail.itemType === "job";
  const isComment = detail.itemType === "comment";
  return (
    <header className="hn-item-header">
      <div className="hn-item-title-row">
        {isJob ? (
          <span />
        ) : (
          <button
            type="button"
            className={
              detail.upvoted ? "hn-vote-btn is-upvoted" : "hn-vote-btn"
            }
            aria-label={detail.upvoted ? "Unvote item" : "Upvote item"}
            aria-pressed={detail.upvoted}
            onClick={props.onVoteStory}
          >
            <span className="hn-vote-triangle" aria-hidden="true" />
          </button>
        )}

        <div>
          {!isComment && (
            <h1 className="hn-item-title">
              {detail.url === null ? (
                detail.title
              ) : (
                <a
                  href={storyHref(detail.url, props.linkPrefs)}
                  rel="noopener noreferrer"
                  target={props.openExternalInNewTab ? "_blank" : undefined}
                >
                  {detail.title}
                </a>
              )}
              {detail.domain !== null && (
                <span className="hn-story-domain">({detail.domain})</span>
              )}
            </h1>
          )}

          <ItemMetaRow
            detail={detail}
            authenticated={props.authenticated}
            writesEnabled={props.writesEnabled}
            viewerKarma={props.viewerKarma}
            flagged={props.flagged}
            linkPrefs={props.linkPrefs}
            onToggleBookmark={props.onToggleBookmark}
            onToggleFavorite={props.onToggleFavorite}
            onToggleHide={props.onToggleHide}
            onToggleFlag={props.onToggleFlag}
            onVouch={props.onVouch}
          />
          <StoryTopics scores={detail.categoryScores ?? []} />
        </div>
      </div>

      {detail.pollOptions !== undefined && detail.pollOptions.length > 0 && (
        <PollOptionsList
          options={detail.pollOptions}
          onVoteOption={props.onVotePollOption}
        />
      )}

      {detail.tweetPreview !== null && detail.tweetPreview !== undefined && (
        <TweetCard tweet={detail.tweetPreview} />
      )}

      {detail.textBlocks.length > 0 && (
        <div className="hn-item-below">
          <RichText blocks={detail.textBlocks} />
        </div>
      )}

      {!isJob && (
        <TopReplyBox
          itemId={detail.id}
          authenticated={props.authenticated}
          writesEnabled={props.writesEnabled}
          replyPending={props.replyPending}
          onSubmitReply={props.onSubmitReply}
        />
      )}
    </header>
  );
}
