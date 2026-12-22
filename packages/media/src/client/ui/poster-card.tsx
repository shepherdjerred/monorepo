import { useId, type ReactNode } from "react";
import { Link, type To } from "react-router";
import type { Copy } from "#client/presentation/copy.ts";
import { classNames } from "./class-names.ts";
import { Poster } from "./poster.tsx";
import { WatchedCardBadge } from "#client/watched/badge.tsx";
import { PosterPlace, useOpensTitle } from "./motion/title-transition.ts";
import styles from "./poster-card.module.css";

const cx = classNames(styles);

/**
 * The rendered width of a poster in `PosterGrid`, for the browser's choice
 * among the proxy's image widths: about 160px beside the sidebar, a third of
 * the screen on a phone.
 */
const GRID_SIZES = "(min-width: 761px) 160px, 30vw";

/** The rendered width of a poster in a rail (`poster-rail.module.css`). */
const RAIL_SIZES = "(min-width: 761px) 168px, 124px";

/** One phrase about a title, on its tone's fill. */
export function StatePill({
  state,
  onArt = false,
  invites = false,
  id,
}: {
  state: Copy;
  /** Pinned to the corner of the poster it sits on. */
  onArt?: boolean;
  /**
   * The phrase offers something to do instead of reporting where the title
   * stands, so it is drawn apart from the tones, with a plus for the dot.
   */
  invites?: boolean;
  id?: string;
}) {
  return (
    <span
      className={onArt ? `${cx("state")} ${cx("onArt")}` : cx("state")}
      data-tone={state.tone}
      data-invites={invites ? "true" : undefined}
      id={id}
    >
      {state.label}
    </span>
  );
}

function posterCardLabelIds(
  id: string,
  parts: { hasState: boolean; watched: boolean; hasNote: boolean },
): string {
  const named = [`${id}-title`, `${id}-detail`];
  if (parts.watched) named.unshift(`${id}-watched`);
  if (parts.hasState) named.unshift(`${id}-state`);
  if (parts.hasNote) named.push(`${id}-note`);
  return named.join(" ");
}

function PosterCardArt({
  id,
  posterPath,
  title,
  inRail,
  carries,
  state,
  invites,
  watched,
}: {
  id: string;
  posterPath: string | null;
  title: string;
  inRail: boolean;
  carries: boolean;
  state: Copy | null;
  invites: boolean;
  watched: boolean;
}) {
  return (
    <div className={cx("art")}>
      <Poster
        path={posterPath}
        title={title}
        sizes={inRail ? RAIL_SIZES : GRID_SIZES}
        carries={carries}
      />
      {state !== null && (
        <StatePill state={state} invites={invites} onArt id={`${id}-state`} />
      )}
      {state !== null && watched && " "}
      {watched && <WatchedCardBadge id={`${id}-watched`} />}
    </div>
  );
}

/**
 * A title as its poster: the art, one phrase saying where the title stands,
 * its name, and a line of detail. The whole card is one link, so it holds no
 * other control. The link is named in the order its words are drawn, state,
 * watched, title, detail and note, so its spoken name starts with the words in
 * sight (WCAG 2.5.3, Label in Name). The spaces between the blocks render
 * nothing; they keep the words apart when the text is read as one string.
 *
 * `state` is null when nothing is known about the title, which is not the
 * same as any state. `note` is a second line of detail for the cards that
 * have something more to say. In a `rail` every card takes the same room
 * whatever its text, so a row of them never changes height.
 */
export function PosterCard({
  to,
  title,
  detail,
  note = null,
  posterPath,
  state,
  invites = false,
  watched = false,
  headingLevel = 2,
  layout = "grid",
}: {
  to: To;
  title: string;
  detail: string;
  note?: string | null;
  posterPath: string | null;
  state: Copy | null;
  /** See `StatePill`. */
  invites?: boolean;
  /** Marks titles the signed-in viewer has watched previously. */
  watched?: boolean;
  /** One below the heading of the list the card is in. */
  headingLevel?: 2 | 3;
  layout?: "grid" | "rail";
}) {
  const id = useId();
  const opens = useOpensTitle(to, { path: posterPath, title });
  const Heading = headingLevel === 2 ? "h2" : "h3";
  const inRail = layout === "rail";
  const labelledBy = posterCardLabelIds(id, {
    hasState: state !== null,
    watched,
    hasNote: note !== null,
  });
  return (
    <article>
      <Link
        className={inRail ? `${cx("card")} ${cx("inRail")}` : cx("card")}
        to={to}
        {...opens.link}
        aria-labelledby={labelledBy}
      >
        <PosterCardArt
          id={id}
          posterPath={posterPath}
          title={title}
          inRail={inRail}
          carries={opens.carries}
          state={state}
          invites={invites}
          watched={watched}
        />{" "}
        <div className={cx("text")}>
          <Heading className={cx("title")} id={`${id}-title`}>
            {title}
          </Heading>{" "}
          <p className={cx("detail")} id={`${id}-detail`}>
            {detail}
          </p>
          {note !== null && (
            <>
              {" "}
              <p className={cx("note")} id={`${id}-note`}>
                {note}
              </p>
            </>
          )}
        </div>
      </Link>
    </article>
  );
}

/**
 * Poster cards in as many columns as the space they are given holds: the
 * count follows the grid's own width, not the screen's, so it is right with
 * or without the sidebar.
 */
export function PosterGrid({
  label,
  busy = false,
  children,
}: {
  label: string;
  /** Dims the grid while a newer set of titles is on its way. */
  busy?: boolean;
  children: ReactNode;
}) {
  return (
    <div className={cx("gridFrame")}>
      <ul className={cx("grid")} aria-label={label} aria-busy={busy}>
        <PosterPlace value={label}>{children}</PosterPlace>
      </ul>
    </div>
  );
}
