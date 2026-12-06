import { Panel } from "@scout-for-lol/design-system/components/surfaces/panel";
import { PersonInitial } from "@scout-for-lol/design-system/domain/profile/person-initial";
import { SECTION_HEADING } from "#src/components/live/live-classes.ts";
import type { CompareData, RankPanel } from "#src/lib/compare/compare.ts";
import type { RankTrack } from "#src/lib/compare/compare-rank.ts";

function formatLp(side: CompareData["left"]): string {
  return `${side.rank?.lp.toString() ?? ""} LP`;
}

function trackLabel(data: CompareData, track: RankTrack): string {
  return `${data.left.alias} is at ${formatLp(data.left)} and ${data.right.alias} at ${formatLp(data.right)}, across ${track.divisions.join(", ")}.`;
}

/** One track from the lower division to the higher, both people on it. */
function Track(props: { data: CompareData; track: RankTrack }) {
  const { data, track } = props;
  const sideOf = { left: data.left, right: data.right };
  return (
    <>
      <div
        role="img"
        aria-label={trackLabel(data, track)}
        className="relative mx-5 mt-16 h-3 rounded-full bg-[var(--scout-surface-inset)] shadow-[var(--scout-ring)]"
      >
        <i
          className="absolute inset-y-0 rounded-full bg-[color-mix(in_srgb,var(--scout-color-primary)_44%,var(--scout-color-surface))]"
          style={{
            left: `${track.gap.from.toString()}%`,
            width: `${track.gap.width.toString()}%`,
          }}
        />
        {track.ticks.map((tick) => (
          <i
            key={tick}
            className="absolute -top-1.5 -bottom-1.5 -ml-px w-0.5 rounded-[1px] bg-[color-mix(in_srgb,var(--scout-color-text-muted)_60%,transparent)]"
            style={{ left: `${tick.toString()}%` }}
          />
        ))}
        {track.pins.map((pin) => (
          <span
            key={pin.side}
            className="absolute top-1/2 size-0"
            style={{ left: `${pin.percent.toString()}%` }}
          >
            <PersonInitial
              name={sideOf[pin.side].alias}
              size="s"
              you={sideOf[pin.side].isYou}
              className="absolute -top-[18px] -left-[18px] [&_.scout-person__initial]:shadow-[0_0_0_4px_var(--scout-color-surface)]"
            />
            <span className="absolute bottom-[26px] left-0 -translate-x-1/2 font-display text-lg leading-tight font-bold whitespace-nowrap">
              {`${pin.lp.toString()} LP`}
            </span>
          </span>
        ))}
      </div>
      <div
        aria-hidden="true"
        className="mx-5 mt-6 grid text-center text-scout-subtle"
        style={{
          gridTemplateColumns: `repeat(${track.divisions.length.toString()}, minmax(0, 1fr))`,
        }}
      >
        {track.divisions.map((division) => (
          <span key={division}>{division}</span>
        ))}
      </div>
    </>
  );
}

/** How far apart the two ranks are. */
export function CompareRankPanel(props: {
  data: CompareData;
  panel: RankPanel;
}) {
  const { panel } = props;
  return (
    <Panel asChild>
      <section aria-labelledby="compare-rank-h">
        <h2 id="compare-rank-h" className={SECTION_HEADING}>
          Rank
        </h2>
        <p className="mt-3.5 mb-0 font-display text-2xl leading-tight">
          {panel.lead}
        </p>
        {panel.track === undefined ? null : (
          <Track data={props.data} track={panel.track} />
        )}
      </section>
    </Panel>
  );
}
