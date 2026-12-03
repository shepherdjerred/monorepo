import { LaneIcon } from "@scout-for-lol/design-system/assets";
import { GeneratedTipList } from "@scout-for-lol/design-system/domain/tips/generated-tip-list";
import { DelegatedTipTooltips } from "@scout-for-lol/design-system/domain/tips/tip-text";
import type { OutputTip } from "@scout-for-lol/data/tips/output/champion-tips.ts";

/**
 * Tips as static markup. The page mounts the one delegated tooltips island, so
 * a named ability or keyword is a marked phrase and these components ship no
 * script of their own.
 */

/**
 * The champion page's tips, side by side, or one to a row when `stacked`. A tip
 * that names no ability is led by the lane.
 */
export function ChampionTips(props: {
  tips: readonly OutputTip[];
  lane: string;
  stacked?: boolean;
}) {
  return (
    <DelegatedTipTooltips>
      <GeneratedTipList
        tips={props.tips}
        layout="columns"
        className={props.stacked === true ? "champions-tips-stack" : undefined}
        fallbackIcon={
          <span className="scout-generated-tips__disc">
            <LaneIcon lane={props.lane} alt="" />
          </span>
        }
      />
    </DelegatedTipTooltips>
  );
}

/** One side of a matchup, stacked with an icon column. */
export function MatchupTipRows(props: { tips: readonly OutputTip[] }) {
  return (
    <DelegatedTipTooltips>
      <GeneratedTipList tips={props.tips} />
    </DelegatedTipTooltips>
  );
}

/** The other side of a matchup in its closed disclosure; its first tip shows. */
export function MatchupTipsReverse(props: {
  label: string;
  championKey: string;
  tips: readonly OutputTip[];
}) {
  const { label, championKey, tips } = props;
  return (
    <DelegatedTipTooltips>
      <GeneratedTipList
        tips={[]}
        reverse={{ label, champion: championKey, tips }}
      />
    </DelegatedTipTooltips>
  );
}
