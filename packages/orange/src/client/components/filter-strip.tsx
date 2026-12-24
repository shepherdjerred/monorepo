import { Fragment } from "react";
import { Link } from "@tanstack/react-router";
import type {
  ActiveFilter,
  StoryTag,
} from "@shepherdjerred/orange/client/lib/filters.ts";
import type { FilteredStories } from "@shepherdjerred/orange/client/lib/use-filters.ts";

/** One quiet line above a feed, shown only while something is hidden or set. */
export function FilterStrip(props: {
  readonly filters: readonly ActiveFilter[];
  readonly stories: FilteredStories;
}) {
  const { hiddenCount, showHidden, toggle } = props.stories;
  const hiding = props.filters.filter((filter) => filter.action === "HIDE");
  if (hiddenCount === 0 && hiding.length === 0) return null;

  return (
    <div className="hn-filter-strip">
      {hiding.length > 0 && (
        <span>
          <Link to="/filters">hiding</Link>:{" "}
          {hiding.map((filter) => filter.shortLabel).join(", ")}
        </span>
      )}
      {hiddenCount > 0 && (
        <span>
          {hiding.length > 0 && "· "}
          {hiddenCount} hidden{" "}
          <button
            type="button"
            className="hn-meta-action"
            data-track="toggle-hidden-stories"
            onClick={toggle}
          >
            {showHidden ? "hide again" : "show"}
          </button>
        </span>
      )}
    </div>
  );
}

export function StoryTags(props: { readonly tags: readonly StoryTag[] }) {
  return props.tags.map((tag) => (
    <Fragment key={tag.ruleId}>
      {" "}
      <span className="hn-note-chip hn-story-tag" data-color={tag.color}>
        {tag.label}
      </span>
    </Fragment>
  ));
}
