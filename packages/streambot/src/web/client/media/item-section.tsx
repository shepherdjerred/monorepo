import { useId, type ReactNode } from "react";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { FailureNotice } from "@shepherdjerred/streambot/web/client/failure-notice.tsx";
import { MediaCard } from "./media-card.tsx";
import { MediaRow, SkeletonRows } from "./media-row.tsx";
import type { MediaItem } from "./row-model.ts";
import {
  RequestFailure,
  type Load,
} from "@shepherdjerred/streambot/web/client/use-load.ts";
import "@shepherdjerred/streambot/web/client/styles/home.css";

/**
 * A titled list of media from one request: skeleton rows while it loads, its specific error with
 * Retry, a quiet note when it is empty, and otherwise rows (or poster cards).
 */
export function ItemSection<T>(props: {
  title: string;
  load: Load<T>;
  items: (data: T) => readonly MediaItem[];
  onRetry: () => void;
  empty: string;
  layout?: "rows" | "cards";
  /** Shown beside the heading, such as a "See all" link. */
  aside?: ReactNode;
  headingLevel?: "h1" | "h2";
}) {
  const generatedId = useId();
  const Heading = props.headingLevel ?? "h2";
  // A page heading takes the id route changes focus; a section heading gets its own.
  const headingId = Heading === "h1" ? "page-heading" : generatedId;
  const { load } = props;
  const value =
    load.status === "loading"
      ? Loaded.loading()
      : load.status === "failed"
        ? Loaded.failed(new RequestFailure(load.failure))
        : Loaded.done(load.data);
  return (
    <section
      className="section"
      aria-labelledby={headingId}
      aria-busy={load.status === "loading"}
      data-row-scope="section"
    >
      <div className="section-head">
        <Heading
          id={headingId}
          className={Heading === "h1" ? "page-heading" : "section-heading"}
          tabIndex={Heading === "h1" ? -1 : undefined}
        >
          {props.title}
        </Heading>
        {props.aside}
      </div>
      <LoadingBlock
        values={{ value }}
        delayMs={0}
        minDurationMs={0}
        fallback={
          <ul className="rows">
            <SkeletonRows count={3} />
          </ul>
        }
        renderError={(errors) => {
          const error = errors[0].error;
          if (!(error instanceof RequestFailure)) throw error;
          return (
            <p className="status">
              <FailureNotice failure={error.failure} onRetry={props.onRetry} />
            </p>
          );
        }}
      >
        {({ value: data }) => {
          const items = props.items(data);
          if (items.length === 0)
            return <p className="empty-note">{props.empty}</p>;
          return props.layout === "cards" ? (
            <ul className="cards">
              {items.map((item) => (
                <MediaCard key={item.key} item={item} />
              ))}
            </ul>
          ) : (
            <ul className="rows">
              {items.map((item) => (
                <MediaRow key={item.key} item={item} />
              ))}
            </ul>
          );
        }}
      </LoadingBlock>
    </section>
  );
}
