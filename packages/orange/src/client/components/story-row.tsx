import { Link } from "@tanstack/react-router";
import type { StoryItem } from "@shepherdjerred/orange/shared/types.ts";
import type { StoryFilterResult } from "@shepherdjerred/orange/client/lib/filters.ts";
import { StoryTags } from "./filter-strip.tsx";
import { storyHref, type StoryLinkPrefs } from "./story-links.tsx";
import { StoryMetaLine } from "./story-meta.tsx";

function StoryVoteButton(props: {
  readonly story: StoryItem;
  readonly authenticated: boolean;
  readonly writesEnabled: boolean;
  readonly onVote: (story: StoryItem) => void;
}) {
  const { story } = props;
  if (story.itemType === "job") {
    return null;
  }

  const canVoteDirectly = props.authenticated && props.writesEnabled;
  const voteVerb = story.upvoted ? "Unvote" : "Upvote";
  const voteTitle = canVoteDirectly ? voteVerb : "Sign in with HN to upvote";

  return (
    <button
      type="button"
      className={story.upvoted ? "hn-vote-btn is-upvoted" : "hn-vote-btn"}
      data-track="story-vote"
      aria-label={
        story.upvoted
          ? `Remove upvote on ${story.title}`
          : `Upvote ${story.title}`
      }
      aria-pressed={story.upvoted}
      title={voteTitle}
      onClick={() => {
        props.onVote(story);
      }}
    >
      <span className="hn-vote-triangle" aria-hidden="true" />
    </button>
  );
}

function StoryTitleLine(props: {
  readonly story: StoryItem;
  readonly openExternalInNewTab: boolean;
  readonly linkPrefs: StoryLinkPrefs;
  readonly filterResult: StoryFilterResult | undefined;
}) {
  const { story } = props;

  return (
    <div className="hn-story-title-line">
      {story.url === null ? (
        <Link
          to="/item/$id"
          params={{ id: String(story.id) }}
          className="hn-story-title-link"
        >
          {story.title}
        </Link>
      ) : (
        <a
          href={storyHref(story.url, props.linkPrefs)}
          className="hn-story-title-link"
          rel="noopener noreferrer"
          target={props.openExternalInNewTab ? "_blank" : undefined}
        >
          {story.title}
        </a>
      )}
      {story.domain !== null && (
        <span className="hn-story-domain">
          (
          <Link
            to="/search"
            search={{
              q: story.domain,
              type: "story",
              sort: "date",
              range: "all",
              page: 0,
            }}
          >
            {story.domain}
          </Link>
          )
        </span>
      )}
      <StoryTags tags={props.filterResult?.tags ?? []} />
    </div>
  );
}

export function StoryRow(props: {
  readonly story: StoryItem;
  readonly focused: boolean;
  readonly authenticated: boolean;
  readonly writesEnabled: boolean;
  readonly linkPrefs: StoryLinkPrefs;
  readonly filterResult?: StoryFilterResult | undefined;
  readonly openExternalInNewTab: boolean;
  readonly onVote: (story: StoryItem) => void;
  readonly onToggleBookmark: (story: StoryItem) => void;
  readonly onToggleHide: (story: StoryItem) => void;
  readonly onShare?: (story: StoryItem) => void;
}) {
  const { story } = props;
  const rowClasses = [
    "hn-story-row",
    props.focused ? "is-focused" : "",
    story.visited ? "is-visited" : "",
    props.filterResult?.dimmed === true ? "is-dimmed" : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <li className={rowClasses} data-story-id={story.id}>
      <span className="hn-story-rank">
        {story.rank === null ? "" : `${String(story.rank)}.`}
      </span>

      <div>
        <StoryVoteButton
          story={story}
          authenticated={props.authenticated}
          writesEnabled={props.writesEnabled}
          onVote={props.onVote}
        />
      </div>

      <div className="hn-story-body">
        <StoryTitleLine
          story={story}
          openExternalInNewTab={props.openExternalInNewTab}
          linkPrefs={props.linkPrefs}
          filterResult={props.filterResult}
        />
        <StoryMetaLine
          story={story}
          authenticated={props.authenticated}
          linkPrefs={props.linkPrefs}
          onToggleBookmark={props.onToggleBookmark}
          onToggleHide={props.onToggleHide}
          onShare={props.onShare}
        />
      </div>
    </li>
  );
}
