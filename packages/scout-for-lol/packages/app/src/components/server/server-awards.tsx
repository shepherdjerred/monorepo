import { championNameToDisplayName } from "@scout-for-lol/data";
import { Panel } from "@scout-for-lol/design-system/components/surfaces/panel";
import { ChampionFace } from "@scout-for-lol/design-system/domain/profile/champion-face";
import { Sticker } from "@scout-for-lol/design-system/domain/rows/sticker";
import { Link } from "react-router";
import { SECTION_HEADING } from "#src/components/server/server-classes.ts";
import { useSpaLink } from "#src/hooks/use-spa-link.ts";
import {
  championPath,
  type AwardLine,
  type ServerPageData,
} from "#src/lib/server/server-page.ts";

function Award(props: { line: AwardLine }) {
  const { line } = props;
  const link = useSpaLink(line.to);
  return (
    <Sticker
      title={line.title}
      detail={line.detail}
      who={line.who}
      href={link.href}
      onClick={link.onClick}
    />
  );
}

/** The week's awards that somebody earned. */
export function ServerAwards(props: { lines: readonly AwardLine[] }) {
  return (
    <Panel variant="open" asChild>
      <section aria-labelledby="awards-h">
        <h2 id="awards-h" className={SECTION_HEADING}>
          This week&apos;s awards
        </h2>
        <ul className="m-0 mt-3.5 grid list-none justify-items-start gap-2.5 p-0 max-sm:justify-items-stretch">
          {props.lines.map((line) => (
            <li key={line.key} className="contents">
              <Award line={line} />
            </li>
          ))}
        </ul>
      </section>
    </Panel>
  );
}

/** The champions the server plays most. */
export function ServerPlays(props: {
  champions: ServerPageData["plays"]["champions"];
}) {
  return (
    <Panel variant="open" asChild>
      <section aria-labelledby="plays-h">
        <h2 id="plays-h" className={SECTION_HEADING}>
          What the server plays
        </h2>
        <ul className="m-0 mt-2.5 grid list-none grid-cols-3 gap-2 p-0 max-sm:gap-0">
          {props.champions.map((champion) => (
            <li key={champion.championId}>
              <Link
                to={championPath(champion.championId)}
                className="grid justify-items-center rounded-lg px-1.5 pt-3.5 pb-4 text-center text-scout-ink no-underline hover:bg-scout-surface"
              >
                <ChampionFace champion={champion.championId} size={92} alt="" />
                <b className="mt-3 font-display text-[21px] leading-tight">
                  {championNameToDisplayName(champion.championName)}
                </b>
              </Link>
            </li>
          ))}
        </ul>
      </section>
    </Panel>
  );
}
