import { Panel } from "@scout-for-lol/design-system/components/surfaces/panel";
import { Check } from "lucide-react";
import { Link } from "react-router";
import {
  SECTION_HEADING,
  TEXT_LINK,
} from "#src/components/live/live-classes.ts";
import type { ChallengeLines } from "#src/lib/home/home-page.ts";

/** One disc per step: filled and ticked once done, a ring until then. */
function StepDiscs(props: { steps: { done: number; total: number } }) {
  const { done, total } = props.steps;
  return (
    <div
      role="img"
      aria-label={`${done.toString()} of ${total.toString()} steps done`}
      className="mt-5 flex flex-wrap items-center gap-2.5"
    >
      {Array.from({ length: total }, (_, index) =>
        index < done ? (
          <i
            key={index}
            className="grid size-7 place-items-center rounded-full bg-scout-win text-[var(--scout-color-surface)]"
          >
            <Check aria-hidden="true" className="size-4" strokeWidth={2.6} />
          </i>
        ) : (
          <i
            key={index}
            className="size-7 rounded-full border-2 border-scout-subtle/60"
          />
        ),
      )}
    </div>
  );
}

/** The viewer's active challenge: how far along it is and what it asks. */
export function HomeChallenge(props: { challenge: ChallengeLines }) {
  const { challenge } = props;
  return (
    <Panel asChild>
      <section aria-labelledby="chal-h">
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
          <h2 id="chal-h" className={SECTION_HEADING}>
            Challenges
          </h2>
          <Link to="/challenges" className={TEXT_LINK}>
            See all
          </Link>
        </div>
        <p className="mt-4 mb-0 font-display text-3xl leading-tight">
          <Link to={challenge.to} className="hover:text-scout-brand">
            {challenge.lead}
          </Link>
        </p>
        <p className="mt-2 mb-0 max-w-[46ch] text-lg text-pretty text-scout-subtle">
          {challenge.sub}
        </p>
        {challenge.steps === null ? null : (
          <StepDiscs steps={challenge.steps} />
        )}
      </section>
    </Panel>
  );
}
