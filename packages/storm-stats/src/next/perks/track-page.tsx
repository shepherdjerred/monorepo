import { formatCount } from "@shepherdjerred/storm-stats/shared/format/format.ts";
import { Loaded } from "@shepherdjerred/loaded";
import { iconFile, itemPictureFile } from "@shepherdjerred/storm-theme/art";
import { Panel, StatTiles } from "@shepherdjerred/storm-theme/react";
import { Picture } from "@shepherdjerred/storm-stats/next/ui/picture.tsx";
import { QueryRegion } from "@shepherdjerred/storm-stats/next/ui/query-region.tsx";
import { SiteLink } from "@shepherdjerred/storm-stats/next/ui/site-link.tsx";
import { PlayerAvatar } from "@shepherdjerred/storm-stats/web/player-head.tsx";
import { useApiQuery } from "@shepherdjerred/storm-stats/web/api.ts";
import {
  PERK_TRACKS_API_PATH,
  PerkTracksResponseSchema,
  type TrackHolder,
} from "@shepherdjerred/storm-stats/shared/next/perks/tracks-api.ts";
import {
  PERK_PICTURES,
  perkPicture,
} from "@shepherdjerred/storm-stats/shared/next/perks/pictures.ts";
import { TRACKS_CATALOG } from "@shepherdjerred/storm-stats/shared/next/perks/tracks-catalog.ts";
import type { TrackDefinition } from "@shepherdjerred/storm-stats/shared/next/perks/tracks-catalog-schema.ts";
import { InUse } from "./in-use.tsx";
import { TrackColors, trackPaint } from "./parts.tsx";

const { numerals } = TRACKS_CATALOG;
const HEADS_SHOWN = 6;

function Holders({ holders }: { readonly holders: readonly TrackHolder[] }) {
  if (holders.length === 0)
    return <span className="statsHolderCount stormMuted">Nobody yet</span>;
  return (
    <span className="statsHolderCount">
      <span className="statsHeads">
        {holders.slice(0, HEADS_SHOWN).map(({ player }) => (
          <SiteLink
            key={player.uuid}
            href={`/player/${player.uuid}`}
            aria-label={player.name}
          >
            <PlayerAvatar seed={player.uuid} skinHash={player.skinHash} />
          </SiteLink>
        ))}
      </span>
      <span className="stormMuted">
        {formatCount(holders.length, "player")}
      </span>
    </span>
  );
}

/** What a level unlocks, from the server's files, and who has it. */
function Levels({
  track,
  players,
}: {
  readonly track: TrackDefinition;
  /** Null until it is known. */
  readonly players: readonly TrackHolder[] | null;
}) {
  return (
    <Panel title="What each level unlocks" flush>
      <ol className="statsLevels">
        {track.levels.map(({ title, price, unlocks }, index) => {
          const holders = players?.filter(
            ({ levels }) => levels[track.id] > index,
          );
          return (
            <li
              className="statsLevel"
              key={title}
              data-held={holders?.length !== 0}
            >
              <span
                className="statsNumeral"
                style={
                  holders === undefined || holders.length === 0
                    ? undefined
                    : { color: trackPaint(track.id) }
                }
              >
                {numerals[index]}
              </span>
              <span className="statsLevelName">
                <b>{title}</b>
                <span className="stormMuted">
                  {price.toLocaleString("en-US")} crystals
                </span>
              </span>
              <ul className="statsUnlocks">
                {unlocks.map((unlock) => (
                  <li className="statsUnlock" key={unlock}>
                    <Picture
                      file={itemPictureFile(
                        perkPicture(PERK_PICTURES.unlocks, unlock),
                      )}
                      size={32}
                      slot
                    />
                    {unlock}
                  </li>
                ))}
              </ul>
              {holders === undefined ? null : <Holders holders={holders} />}
            </li>
          );
        })}
      </ol>
    </Panel>
  );
}

export function TrackPage({ track }: { readonly track: TrackDefinition }) {
  const query = useApiQuery(PERK_TRACKS_API_PATH, PerkTracksResponseSchema);
  const players = Loaded.getOrElse(query.state, undefined)?.players ?? null;
  const allLevels = track.levels.reduce((sum, { price }) => sum + price, 0);
  return (
    <TrackColors>
      <p className="statsSummary">{track.summary}</p>
      <QueryRegion query={query} label="Loading players">
        {(data) => (
          <Panel>
            <StatTiles
              items={[
                {
                  key: "holders",
                  label: `of ${formatCount(data.players.length, "player")} with any track`,
                  value: data.players.filter(
                    ({ levels }) => levels[track.id] > 0,
                  ).length,
                  icon: <Picture file={iconFile(track.id)} size={32} />,
                },
                {
                  key: "first",
                  label: "chose it first",
                  value: data.players.filter(
                    ({ primary }) => primary === track.id,
                  ).length,
                  icon: <Picture file={itemPictureFile("compass")} size={32} />,
                },
                {
                  key: "price",
                  label: "crystals for all five levels, bought first",
                  value: allLevels.toLocaleString("en-US"),
                  icon: <Picture file={iconFile("crystal")} size={32} />,
                },
              ]}
            />
          </Panel>
        )}
      </QueryRegion>
      <InUse tracks={[track.id]} title="In use" />
      <Levels track={track} players={players} />
    </TrackColors>
  );
}
