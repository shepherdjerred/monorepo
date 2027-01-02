import type { ReactNode } from "react";
import { iconFile, itemPictureFile } from "@shepherdjerred/storm-theme/art";
import { Picture } from "@shepherdjerred/storm-stats/next/ui/picture.tsx";
import { TownLink } from "@shepherdjerred/storm-stats/next/ui/entity-links.tsx";
import { SiteLink } from "@shepherdjerred/storm-stats/next/ui/site-link.tsx";
import { inWords } from "@shepherdjerred/storm-stats/shared/next/pages.ts";
import type { OverviewSpotlightResponse } from "@shepherdjerred/storm-stats/shared/next/overview.ts";
import {
  formatCount,
  formatInt,
  formatPercent,
  formatTrackLevel,
} from "@shepherdjerred/storm-stats/shared/format/format.ts";
import { Column, Head, Row } from "./parts.tsx";

function Perks({
  perks,
}: {
  readonly perks: OverviewSpotlightResponse["perks"];
}) {
  return (
    <Column title="Perks" href="/perks" linkLabel="All perks">
      <ul className="overviewList">
        {perks.map(({ track, players, topLevel }) => (
          <Row
            key={track}
            lead={<Picture file={iconFile(track)} size={32} slot />}
            title={
              <SiteLink href={`/perks/${track}`}>
                <b>{inWords(track)}</b>
              </SiteLink>
            }
            detail={`${formatCount(players, "player")}, up to ${formatTrackLevel(topLevel).replace("Level", "level")}`}
          />
        ))}
      </ul>
    </Column>
  );
}

function Towns({
  towns,
}: {
  readonly towns: OverviewSpotlightResponse["towns"];
}) {
  return (
    <Column title="Towns" href="/towns" linkLabel="All towns">
      <ul className="overviewList">
        {towns.map(({ name, claims, members, owner }) => (
          <Row
            key={name}
            lead={owner === null ? undefined : <Head player={owner} />}
            title={
              <b>
                <TownLink name={name} />
              </b>
            }
            detail={`${formatCount(claims, "chunk")}, ${formatCount(members, "member")}`}
          />
        ))}
      </ul>
    </Column>
  );
}

function FlowArt({ file }: { readonly file: string }) {
  return <Picture file={file} size={32} slot />;
}

function Economy({
  economy,
}: {
  readonly economy: NonNullable<OverviewSpotlightResponse["economy"]>;
}) {
  const { earned, spent, fromEvents, fromQuests } = economy;
  const share = (part: number) =>
    `${formatPercent(earned === 0 ? 0 : (part / earned) * 100, 0)} of what was earned`;
  return (
    <Column title="Economy" href="/economy" linkLabel="All of it">
      <ul className="overviewList">
        <Row
          lead={<FlowArt file={iconFile("crystal")} />}
          title={<b>{formatInt(earned)} crystals earned</b>}
          detail="in the last 7 full days"
        />
        <Row
          lead={<FlowArt file={itemPictureFile("ender_pearl")} />}
          title={<b>{formatInt(spent)} crystals spent</b>}
          detail="in the same days"
        />
        {fromEvents === 0 ? null : (
          <Row
            lead={<FlowArt file={itemPictureFile("firework_rocket")} />}
            title={<b>{formatInt(fromEvents)} from events</b>}
            detail={share(fromEvents)}
          />
        )}
        {fromQuests === 0 ? null : (
          <Row
            lead={<FlowArt file={itemPictureFile("writable_book")} />}
            title={<b>{formatInt(fromQuests)} from quests</b>}
            detail={share(fromQuests)}
          />
        )}
      </ul>
    </Column>
  );
}

/** Perks, towns and the economy side by side. */
export function Spotlight({
  data,
}: {
  readonly data: OverviewSpotlightResponse;
}): ReactNode {
  const { perks, towns, economy } = data;
  if (economy === null && perks.length === 0 && towns.length === 0) return null;
  return (
    <div className="stormPanel overviewColumns">
      {perks.length === 0 ? null : <Perks perks={perks} />}
      {towns.length === 0 ? null : <Towns towns={towns} />}
      {economy === null ? null : <Economy economy={economy} />}
    </div>
  );
}
