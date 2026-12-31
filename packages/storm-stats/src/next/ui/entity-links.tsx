import type { ReactNode } from "react";
import { inWords } from "@shepherdjerred/storm-stats/shared/next/pages.ts";
import { displayPlayerName } from "@shepherdjerred/storm-stats/shared/player-name.ts";
import { PlayerAvatar } from "@shepherdjerred/storm-stats/web/player-head.tsx";
import { Picture } from "./picture.tsx";
import { SiteLink } from "./site-link.tsx";

/** A player's head and name, linked to their page by id. */
export function PlayerLink({
  uuid,
  name,
  skinHash,
}: {
  readonly uuid: string;
  readonly name: string | null;
  readonly skinHash?: string | null;
}): ReactNode {
  return (
    <SiteLink className="statsEntity" href={`/player/${uuid}`}>
      <PlayerAvatar seed={uuid} skinHash={skinHash} />
      {displayPlayerName(name, uuid)}
    </SiteLink>
  );
}

export function TownLink({ name }: { readonly name: string }): ReactNode {
  return (
    <SiteLink href={`/towns/${encodeURIComponent(name)}`}>{name}</SiteLink>
  );
}

/** An item, by its Minecraft id without the namespace: `oak_log`. */
export function ItemLink({
  id,
  name,
  picture,
}: {
  readonly id: string;
  /** The game's own name, where the id in words isn't it. */
  readonly name?: string;
  /** The file of its picture (see `Picture`). */
  readonly picture?: string;
}): ReactNode {
  return (
    <SiteLink className="statsEntity" href={`/items/${encodeURIComponent(id)}`}>
      {picture === undefined ? null : <Picture file={picture} />}
      {name ?? inWords(id)}
    </SiteLink>
  );
}
