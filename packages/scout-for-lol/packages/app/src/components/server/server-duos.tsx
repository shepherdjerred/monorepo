import { Panel } from "@scout-for-lol/design-system/components/surfaces/panel";
import { FaceStack } from "@scout-for-lol/design-system/domain/rows/face-stack";
import { SECTION_HEADING } from "#src/components/server/server-classes.ts";
import { useSpaLink } from "#src/hooks/use-spa-link.ts";
import { tallyDots } from "#src/lib/format/tally-dots.ts";
import {
  duoLine,
  duoLinkTarget,
  duoName,
  personPath,
  type ServerDuo,
} from "#src/lib/server/server-page.ts";

const LOSS_RING =
  "shadow-[inset_0_0_0_2px_color-mix(in_srgb,var(--scout-color-danger-on-surface)_58%,var(--scout-color-surface))]";

/** Games together as dots: wins filled, losses ringed. */
function Tally(props: { duo: ServerDuo }) {
  const { wins, losses } = tallyDots(props.duo);
  return (
    <span aria-hidden="true" className="mt-3 flex gap-[5px]">
      {Array.from({ length: wins }, (_, index) => (
        <i
          key={`w${index.toString()}`}
          className="size-3 rounded-full bg-scout-win-fill"
        />
      ))}
      {Array.from({ length: losses }, (_, index) => (
        <i
          key={`l${index.toString()}`}
          className={`size-3 rounded-full ${LOSS_RING}`}
        />
      ))}
    </span>
  );
}

function Duo(props: { duo: ServerDuo }) {
  const { duo } = props;
  const link = useSpaLink(personPath(duoLinkTarget(duo)));
  return (
    <a
      href={link.href}
      onClick={link.onClick}
      className="group grid justify-items-start rounded-lg px-3 pt-3 pb-3.5 leading-snug text-scout-ink no-underline hover:bg-[var(--scout-surface-inset)] sm:px-[18px] sm:pt-4 sm:pb-[18px]"
    >
      {/* The names are written below, so the faces stay silent. */}
      <span aria-hidden="true" className="mb-3 flex">
        <FaceStack
          people={duo.players.map((player) => ({
            name: player.alias,
            you: player.isYou,
          }))}
        />
      </span>
      <b className="font-display text-xl group-hover:text-scout-brand">
        {duoName(duo)}
      </b>
      <span className="text-scout-subtle">{duoLine(duo)}</span>
      <Tally duo={duo} />
    </a>
  );
}

/** The pairs who queue together most, and how those games went. */
export function ServerDuos(props: { duos: readonly ServerDuo[] }) {
  return (
    <Panel asChild>
      <section aria-labelledby="duos-h">
        <h2 id="duos-h" className={SECTION_HEADING}>
          Best duos
        </h2>
        <ul className="m-0 mt-4 grid list-none gap-0.5 p-0 sm:-mx-[18px] sm:-mb-2 sm:grid-cols-3 sm:gap-2">
          {props.duos.map((duo) => (
            <li key={duo.players.map((player) => player.playerId).join("-")}>
              <Duo duo={duo} />
            </li>
          ))}
        </ul>
      </section>
    </Panel>
  );
}
