import { NameText } from "@scout-for-lol/design-system/domain/profile/name-text";
import { PersonInitial } from "@scout-for-lol/design-system/domain/profile/person-initial";
import { Spark } from "@scout-for-lol/design-system/domain/rows/spark";
import { Link } from "react-router";
import type { FeedLine } from "#src/lib/home/home-page.ts";

/** The person's initial, wearing the champion, or a spark where there is no game. */
function FeedFace(props: { line: FeedLine }) {
  const { line } = props;
  if (line.championId !== null) {
    return <PersonInitial name={line.person} champion={line.championId} />;
  }
  return (
    <span className="relative inline-block">
      <PersonInitial name={line.person} />
      <span
        aria-hidden="true"
        className="absolute -right-1.5 -bottom-1.5 grid size-6 place-items-center rounded-full bg-[var(--scout-color-primary)] text-[var(--scout-color-primary-text)] shadow-[0_0_0_2.5px_var(--scout-color-surface)] group-hover:shadow-[0_0_0_2.5px_var(--scout-surface-inset)]"
      >
        <Spark size={12} />
      </span>
    </span>
  );
}

/** One thing a friend did, as a sentence that links to it. */
export function HomeFeedRow(props: { line: FeedLine }) {
  const { line } = props;
  return (
    <Link
      to={line.to}
      className="group grid grid-cols-[46px_minmax(0,1fr)_auto] items-center gap-4 rounded-[var(--scout-radius-pill)] py-[9px] pr-4 pl-3.5 hover:bg-[var(--scout-surface-inset)] max-[720px]:grid-cols-[46px_minmax(0,1fr)] max-[720px]:items-start max-[720px]:gap-y-0 max-[720px]:rounded-[var(--scout-radius-panel)]"
    >
      <FeedFace line={line} />
      <span className="min-w-0 leading-snug">
        <b className="inline-block max-w-[11em] align-bottom font-bold">
          <NameText>{line.lead}</NameText>
        </b>
        {line.rest}
        {line.highlight === null ? null : (
          <span
            className="ml-[7px] inline-flex align-[-1px] text-[var(--scout-color-primary)]"
            title={line.highlight}
          >
            <Spark />
            <span className="scout-sr-only">{line.highlight}</span>
          </span>
        )}
      </span>
      <span className="whitespace-nowrap text-scout-subtle max-[720px]:col-start-2">
        {line.when}
      </span>
    </Link>
  );
}
