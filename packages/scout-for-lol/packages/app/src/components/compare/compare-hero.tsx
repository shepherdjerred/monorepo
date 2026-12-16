import { RankCrest } from "@scout-for-lol/design-system/assets";
import { HeroPanel } from "@scout-for-lol/design-system/domain/profile/hero-panel";
import { PersonInitial } from "@scout-for-lol/design-system/domain/profile/person-initial";
import { Link } from "react-router";
import { CompareChange } from "#src/components/compare/compare-change.tsx";
import {
  compareLead,
  compareTitle,
  type CompareData,
  type CompareSide,
} from "#src/lib/compare/compare.ts";
import type { CompareSideName } from "#src/lib/compare/compare-paths.ts";
import { playerPath } from "#src/lib/compare/compare-paths.ts";
import { rankCrestTier, rankLabel } from "#src/lib/live/live-game.ts";

function Who(props: {
  data: CompareData;
  which: CompareSideName;
  side: CompareSide;
}) {
  const { side } = props;
  const { rank } = side;
  return (
    <div className="grid min-w-0 justify-items-center text-center">
      {rank === null ? (
        <PersonInitial name={side.alias} size="l" you={side.isYou} />
      ) : (
        <span className="relative mb-[-4px] block">
          <RankCrest
            rank={rankCrestTier(rank)}
            alt=""
            className="size-[104px] sm:size-32"
          />
          <PersonInitial
            name={side.alias}
            size="s"
            you={side.isYou}
            className="absolute right-1 bottom-2.5 sm:right-2.5 sm:bottom-3.5 [&_.scout-person__initial]:shadow-[0_0_0_3px_var(--scout-color-surface)]"
          />
        </span>
      )}
      <Link
        to={playerPath(side.playerId)}
        className="inline-flex min-h-11 items-center font-display text-xl leading-tight font-bold hover:text-scout-brand sm:text-2xl"
      >
        {side.alias}
      </Link>
      {rank === null ? null : (
        <span className="text-scout-subtle">
          {`${rankLabel(rank)}, ${rank.lp.toString()} LP`}
        </span>
      )}
      <span className="mt-3.5">
        <CompareChange data={props.data} which={props.which} />
      </span>
    </div>
  );
}

/** The lead panel: the two people side by side, with how they stand. */
export function CompareHero(props: { data: CompareData }) {
  const { data } = props;
  const lead = compareLead(data);
  return (
    <HeroPanel aria-labelledby="compare-h" className="max-[720px]:[&>div]:pt-6">
      <div className="flex flex-wrap items-center justify-between gap-x-12 gap-y-6 max-[720px]:flex-col-reverse max-[720px]:flex-nowrap max-[720px]:items-stretch">
        <div className="min-w-0 min-[721px]:flex-1 min-[721px]:basis-80">
          <h1
            id="compare-h"
            className="m-0 font-display text-5xl leading-none font-bold [overflow-wrap:anywhere] sm:text-6xl"
          >
            {compareTitle(data)}
          </h1>
          {lead === "" ? null : (
            <p className="mt-4 mb-0 max-w-[34ch] font-display text-3xl leading-tight text-balance">
              {lead}
            </p>
          )}
        </div>
        <div className="grid grid-cols-2 items-start gap-x-6 sm:gap-x-10">
          <Who data={data} which="left" side={data.left} />
          <Who data={data} which="right" side={data.right} />
        </div>
      </div>
    </HeroPanel>
  );
}
