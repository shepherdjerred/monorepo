import type { DiscordGuildId } from "@scout-for-lol/data";
import { ArtFigure, PeopleRings } from "@scout-for-lol/design-system/art";
import { chipVariants } from "@scout-for-lol/design-system/components/surfaces/chip";
import { HeroPanel } from "@scout-for-lol/design-system/domain/profile/hero-panel";
import { Link } from "react-router";
import { HERO_TITLE } from "#src/components/friendly-classes.ts";

/**
 * The top of a server's management page: its name, how much Scout follows
 * there, and the things to start. The figure has one ring for each followed
 * player, the viewer's in their own colour.
 */
export function ServerManageHero(props: {
  guildId: DiscordGuildId;
  name: string;
  /** Omitted when the viewer may not read subscriptions. */
  line: string | undefined;
  rings: readonly { id: string; you: boolean }[];
  onAddPlayer: (() => void) | undefined;
  canCreateReport: boolean;
  canCreateCompetition: boolean;
}) {
  return (
    <HeroPanel
      aria-labelledby="manage-h"
      {...(props.rings.length === 0
        ? {}
        : {
            artSlot: (
              <ArtFigure>
                <PeopleRings
                  people={props.rings.map((ring) => ({ ...ring, value: 1 }))}
                />
              </ArtFigure>
            ),
          })}
    >
      <div className="grid min-w-0 justify-items-start gap-4">
        <h1 id="manage-h" className={HERO_TITLE}>
          {props.name}
        </h1>
        {props.line === undefined ? null : (
          <p className="m-0 max-w-[24ch] font-display text-3xl leading-tight text-balance">
            {props.line}
          </p>
        )}
        <div className="mt-1 flex flex-wrap gap-2">
          {props.onAddPlayer === undefined ? null : (
            <button
              type="button"
              aria-haspopup="dialog"
              className={chipVariants({ variant: "go" })}
              onClick={props.onAddPlayer}
            >
              Add a player
            </button>
          )}
          {props.canCreateReport ? (
            <Link
              to={`/g/${props.guildId}/reports/new`}
              className={chipVariants({ variant: "default" })}
            >
              New report
            </Link>
          ) : null}
          {props.canCreateCompetition ? (
            <Link
              to={`/g/${props.guildId}/competitions/new`}
              className={chipVariants({ variant: "default" })}
            >
              New competition
            </Link>
          ) : null}
        </div>
      </div>
    </HeroPanel>
  );
}
