import { Link } from "@tanstack/react-router";
import type {
  StoryCategoryScoreDto,
  TweetPreview,
} from "@shepherdjerred/orange/shared/categories.ts";
import { THRESHOLD_MIN_PROBABILITY } from "@shepherdjerred/orange/shared/preset-categories.ts";

function percent(score: StoryCategoryScoreDto): string {
  return `${String(Math.round(score.probability * 100))}%`;
}

/** How each category scored this story, for tuning filters. */
export function StoryTopics(props: {
  readonly scores: readonly StoryCategoryScoreDto[];
}) {
  const { scores } = props;
  if (scores.length === 0) return null;
  const likely = scores
    .filter((score) => score.probability >= THRESHOLD_MIN_PROBABILITY.BROAD)
    .slice(0, 3);

  return (
    <details className="hn-topics">
      <summary data-track="story-topics">
        topics:{" "}
        {likely.length === 0
          ? "none"
          : likely
              .map((score) => `${score.shortLabel} ${percent(score)}`)
              .join(" · ")}
      </summary>
      <ul>
        {scores.map((score) => (
          <li key={score.ruleId}>
            <span>{score.name}</span>
            <span className="hn-topics-score">{percent(score)}</span>
          </li>
        ))}
      </ul>
      <Link to="/filters">Change filters</Link>
    </details>
  );
}

/** The text of a linked X post, readable without an X account. */
export function TweetCard(props: { readonly tweet: TweetPreview }) {
  const { tweet } = props;
  const extras = [
    tweet.isThread ? "part of a thread" : null,
    tweet.hasMedia ? "has media" : null,
  ].filter((entry) => entry !== null);

  return (
    <figure className="hn-tweet">
      <blockquote>{tweet.text}</blockquote>
      {tweet.mediaAlt !== null && (
        <p className="hn-tweet-alt">Image: {tweet.mediaAlt}</p>
      )}
      <figcaption>
        {tweet.authorName} (@{tweet.authorHandle})
        {extras.length > 0 && ` · ${extras.join(" · ")}`}
      </figcaption>
    </figure>
  );
}
