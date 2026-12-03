import { Panel } from "@scout-for-lol/design-system/components/surfaces/panel";
import { ChampionFace } from "@scout-for-lol/design-system/domain/profile/champion-face";
import { PersonInitial } from "@scout-for-lol/design-system/domain/profile/person-initial";
import { WinRateBar } from "@scout-for-lol/design-system/domain/profile/win-rate-bar";
import { Link } from "react-router";
import { SECTION_HEADING } from "#src/components/live/live-classes.ts";
import type {
  AgainstPanel,
  ChampionBar,
  ChampionRow,
} from "#src/lib/compare/compare.ts";

/** The score in the games they played on opposite teams. */
export function CompareAgainst(props: { panel: AgainstPanel }) {
  const { panel } = props;
  return (
    <Panel variant="open" asChild>
      <section aria-labelledby="compare-against-h">
        <h2 id="compare-against-h" className={SECTION_HEADING}>
          Against each other
        </h2>
        <p className="mt-2 mb-0 text-lg">{panel.sub}</p>
        <p
          role="img"
          aria-label={panel.label}
          className="m-0 mt-4 flex items-center gap-4"
        >
          <PersonInitial
            name={panel.left.name}
            size="s"
            you={panel.left.isYou}
          />
          <b className="font-display text-[44px] leading-none">
            {panel.left.wins}
          </b>
          <span className="-mx-0.5 text-scout-subtle">to</span>
          <b className="font-display text-[44px] leading-none">
            {panel.right.wins}
          </b>
          <PersonInitial
            name={panel.right.name}
            size="s"
            you={panel.right.isYou}
          />
        </p>
      </section>
    </Panel>
  );
}

function Bar(props: { bar: ChampionBar }) {
  const { bar } = props;
  return (
    <li className="grid grid-cols-[36px_minmax(0,1fr)] items-center gap-x-3">
      <PersonInitial name={bar.name} size="s" you={bar.isYou} />
      <span className="flex items-center gap-3.5 pr-4">
        <WinRateBar
          className="min-w-0 flex-1"
          value={bar.percent}
          you={bar.isYou}
          showValue={false}
          label={bar.label}
        />
        <b aria-hidden="true" className="font-display text-xl">
          {`${bar.percent.toString()}%`}
        </b>
      </span>
      <span className="col-start-2 -mt-1.5 flex items-center gap-2 text-scout-subtle">
        {`${bar.games.toString()} ${bar.games === 1 ? "game" : "games"}`}
        {bar.smallSample ? (
          <span className="rounded-full bg-[var(--scout-surface-inset)] px-2.5 py-0.5 text-sm font-semibold text-scout-ink shadow-[var(--scout-ring)]">
            Small sample
          </span>
        ) : null}
      </span>
    </li>
  );
}

/** The champions both people play, with each one's rate and games. */
export function CompareChampions(props: { rows: ChampionRow[] }) {
  return (
    <Panel asChild>
      <section aria-labelledby="compare-champions-h">
        <h2 id="compare-champions-h" className={SECTION_HEADING}>
          Champions you both play
        </h2>
        <ul className="m-0 mt-3 grid list-none gap-3.5 p-0">
          {props.rows.map((row) => (
            <li key={row.championId}>
              <Link
                to={`/champions/${row.championId.toString()}`}
                className="flex min-h-[60px] items-center gap-3.5 rounded-[var(--scout-radius-pill)] hover:text-scout-brand sm:-mx-3 sm:px-3"
              >
                <ChampionFace champion={row.championId} alt="" />
                <b className="font-display text-xl">{row.name}</b>
              </Link>
              <ul className="m-0 mt-1 grid list-none gap-1.5 p-0 pl-3 sm:pl-[60px]">
                {row.bars.map((bar) => (
                  <Bar key={bar.side} bar={bar} />
                ))}
              </ul>
            </li>
          ))}
        </ul>
      </section>
    </Panel>
  );
}
