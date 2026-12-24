import { useState } from "react";
import { Link } from "@tanstack/react-router";
import {
  hnItemUrl,
  type StoryDetail,
} from "@shepherdjerred/orange/shared/types.ts";
import { RichText } from "@shepherdjerred/orange/client/components/rich-text.tsx";
import { UserBadge } from "@shepherdjerred/orange/client/components/user-badge.tsx";
import {
  ExternalStoryLinks,
  storyHref,
  type StoryLinkPrefs,
} from "@shepherdjerred/orange/client/components/story-links.tsx";
import { StoryTopics, TweetCard } from "./item-topics.tsx";
import {
  formatExactUnix,
  formatRelativeUnix,
} from "@shepherdjerred/orange/client/lib/time.ts";

function ItemMetaRow(props: {
  readonly detail: StoryDetail;
  readonly authenticated: boolean;
  readonly writesEnabled: boolean;
  readonly linkPrefs: StoryLinkPrefs;
  readonly onToggleBookmark: () => void;
  readonly onToggleFavorite: () => void;
}) {
  const { detail } = props;

  return (
    <div className="hn-story-meta">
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
      <span title={formatExactUnix(detail.time)}>
        {formatRelativeUnix(detail.time)}
      </span>
      <span aria-hidden="true">|</span>
      <span>
        {detail.descendants} {detail.descendants === 1 ? "comment" : "comments"}
      </span>

      {props.authenticated && (
        <>
          <span aria-hidden="true">|</span>
          <button
            type="button"
            className={
              detail.bookmarked ? "hn-meta-action is-active" : "hn-meta-action"
            }
            onClick={props.onToggleBookmark}
          >
            {detail.bookmarked ? "saved" : "save"}
          </button>
          {props.writesEnabled && (
            <>
              <span aria-hidden="true">|</span>
              <button
                type="button"
                className={
                  detail.favorited
                    ? "hn-meta-action is-active"
                    : "hn-meta-action"
                }
                onClick={props.onToggleFavorite}
              >
                {detail.favorited ? "unfavorite" : "favorite"}
              </button>
            </>
          )}
        </>
      )}

      <ExternalStoryLinks
        story={detail}
        prefs={props.linkPrefs}
        hnLabel="open on hn"
      />
    </div>
  );
}

function TopReplyBox(props: {
  readonly itemId: number;
  readonly authenticated: boolean;
  readonly writesEnabled: boolean;
  readonly viewerUsername: string | null;
  readonly replyPending: boolean;
  readonly onSubmitReply: (text: string, onPosted: () => void) => void;
}) {
  const [replyText, setReplyText] = useState("");

  if (!props.authenticated || !props.writesEnabled) {
    return (
      <div
        style={{
          marginTop: "10px",
          fontSize: "12px",
          color: "var(--hn-ink-meta)",
        }}
      >
        <Link to="/login">Sign in with HN</Link> to reply, upvote, and track new
        comments across visits — or{" "}
        <a
          href={hnItemUrl(props.itemId)}
          rel="noopener noreferrer"
          target="_blank"
        >
          reply on news.ycombinator.com
        </a>
        .
      </div>
    );
  }

  return (
    <form
      className="hn-composer"
      style={{ marginTop: "12px" }}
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
      <div className="hn-composer-actions">
        <span className="hn-format-hint">
          Posts to Hacker News as <strong>{props.viewerUsername}</strong>
        </span>
        <button
          type="submit"
          className="hn-btn hn-btn-primary"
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
  readonly viewerUsername: string | null;
  readonly linkPrefs: StoryLinkPrefs;
  readonly openExternalInNewTab: boolean;
  readonly replyPending: boolean;
  readonly onVoteStory: () => void;
  readonly onToggleBookmark: () => void;
  readonly onToggleFavorite: () => void;
  readonly onSubmitReply: (text: string, onPosted: () => void) => void;
}) {
  const { detail } = props;
  return (
    <header className="hn-item-header">
      <div className="hn-item-title-row">
        <button
          type="button"
          className={detail.upvoted ? "hn-vote-btn is-upvoted" : "hn-vote-btn"}
          aria-label={detail.upvoted ? "Unvote story" : "Upvote story"}
          aria-pressed={detail.upvoted}
          onClick={props.onVoteStory}
        >
          <span className="hn-vote-triangle" aria-hidden="true" />
        </button>

        <div>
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

          <ItemMetaRow
            detail={detail}
            authenticated={props.authenticated}
            writesEnabled={props.writesEnabled}
            linkPrefs={props.linkPrefs}
            onToggleBookmark={props.onToggleBookmark}
            onToggleFavorite={props.onToggleFavorite}
          />
          <StoryTopics scores={detail.categoryScores ?? []} />
        </div>
      </div>

      {detail.tweetPreview !== null && detail.tweetPreview !== undefined && (
        <TweetCard tweet={detail.tweetPreview} />
      )}

      {detail.textBlocks.length > 0 && (
        <div className="hn-item-selftext">
          <RichText blocks={detail.textBlocks} />
        </div>
      )}

      <TopReplyBox
        itemId={detail.id}
        authenticated={props.authenticated}
        writesEnabled={props.writesEnabled}
        viewerUsername={props.viewerUsername}
        replyPending={props.replyPending}
        onSubmitReply={props.onSubmitReply}
      />
    </header>
  );
}

export function ThreadToolbar(props: {
  readonly topLevelCount: number;
  readonly totalCount: number;
  readonly newCommentCount: number;
  readonly hasCollapsed: boolean;
  readonly onJumpNextNew: () => void;
  readonly onPrevRoot: () => void;
  readonly onNextRoot: () => void;
  readonly onToggleCollapseAll: () => void;
}) {
  if (props.topLevelCount === 0) {
    return null;
  }

  return (
    <div className="hn-thread-toolbar">
      <div className="hn-thread-toolbar-group">
        <span>
          {props.topLevelCount} top-level · {props.totalCount} total
        </span>
        {props.newCommentCount > 0 && (
          <button
            type="button"
            className="hn-btn hn-btn-primary"
            onClick={props.onJumpNextNew}
          >
            {props.newCommentCount} new · Next new (n)
          </button>
        )}
      </div>
      <div className="hn-thread-toolbar-group">
        <button type="button" className="hn-btn" onClick={props.onPrevRoot}>
          Prev root (k)
        </button>
        <button type="button" className="hn-btn" onClick={props.onNextRoot}>
          Next root (j)
        </button>
        <button
          type="button"
          className="hn-btn"
          onClick={props.onToggleCollapseAll}
        >
          {props.hasCollapsed ? "Expand all" : "Collapse roots"}
        </button>
      </div>
    </div>
  );
}
