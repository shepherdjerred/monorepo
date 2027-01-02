import type { ReactNode } from "react";
import { itemArt } from "@shepherdjerred/storm-stats/next/ui/item-art.ts";
import { Picture } from "@shepherdjerred/storm-stats/next/ui/picture.tsx";
import { Panel } from "@shepherdjerred/storm-theme/react";
import { SiteLink } from "@shepherdjerred/storm-stats/next/ui/site-link.tsx";
import {
  arenaHref,
  type OverviewFirstsResponse,
  type OverviewLeadersResponse,
} from "@shepherdjerred/storm-stats/shared/next/overview.ts";
import {
  formatArenaLabel,
  formatCalendarDayLabel,
  formatCount,
  formatInt,
} from "@shepherdjerred/storm-stats/shared/format/format.ts";
import { formatShardTier } from "@shepherdjerred/storm-stats/shared/format/format-names.ts";
import { Column, Head, Name, Row } from "./parts.tsx";

type First = OverviewFirstsResponse["firsts"][number];

/** An empty slot for an item the theme doesn't draw. */
function FirstArt({ item }: { readonly item: string }) {
  const file = itemArt(item);
  return file === undefined ? (
    <span className="stormSlot" aria-hidden="true" />
  ) : (
    <Picture file={file} size={32} slot />
  );
}

function FirstRow({ first }: { readonly first: First }): ReactNode {
  const { player } = first;
  const day = formatCalendarDayLabel(first.day);
  return (
    <Row
      lead={<FirstArt item={first.kind === "shard" ? first.item : "shield"} />}
      title={
        first.kind === "shard" ? (
          <b>{formatShardTier(first.tier)}</b>
        ) : (
          <SiteLink href={arenaHref(first.arena)}>
            <b>{formatArenaLabel(first.arena)} cleared</b>
          </SiteLink>
        )
      }
      detail={
        first.kind === "arena" && first.others > 0
          ? `${day}, with ${formatCount(first.others, "other")}`
          : day
      }
      end={
        <span className="overviewWho">
          <Name player={player} />
          <Head player={player} />
        </span>
      }
    />
  );
}

export function Firsts({
  data,
}: {
  readonly data: OverviewFirstsResponse;
}): ReactNode {
  const { firsts, openTier } = data;
  if (openTier === null && firsts.length === 0) return null;
  return (
    <Panel
      variant="minor"
      title="Server firsts"
      action={<SiteLink href="/adventure">All firsts</SiteLink>}
    >
      <ul className="overviewList">
        {firsts.map((first) => (
          <FirstRow
            key={`${first.kind} ${first.kind === "shard" ? String(first.tier) : first.arena}`}
            first={first}
          />
        ))}
        {openTier === null ? null : (
          <Row
            lead={<FirstArt item="nether_star" />}
            title={<b className="stormMuted">{formatShardTier(openTier)}</b>}
            detail="Still up for grabs"
          />
        )}
      </ul>
    </Panel>
  );
}

const BOARDS = [
  { key: "playtime", title: "Playtime", suffix: "h" },
  { key: "advancements", title: "Advancements", suffix: "" },
  { key: "mobs", title: "Mobs slain", suffix: "" },
] as const;

export function Leaders({
  data,
}: {
  readonly data: OverviewLeadersResponse;
}): ReactNode {
  const boards = BOARDS.filter(({ key }) => data[key].length > 0);
  if (boards.length === 0) return null;
  return (
    <div className="stormPanel overviewColumns">
      {boards.map(({ key, title, suffix }) => (
        <Column key={key} title={title} href="/leaderboards" linkLabel="All">
          {key === "advancements" ? (
            <p className="overviewAbout stormMuted">All time</p>
          ) : null}
          <ol className="overviewList">
            {data[key].map((player, index) => (
              <Row
                key={player.uuid}
                lead={
                  <>
                    <span className="overviewRank stormMuted">
                      {String(index + 1)}
                    </span>
                    <Head player={player} />
                  </>
                }
                title={<Name player={player} />}
                end={
                  <b>
                    {formatInt(player.value)}
                    {suffix}
                  </b>
                }
              />
            ))}
          </ol>
        </Column>
      ))}
    </div>
  );
}
