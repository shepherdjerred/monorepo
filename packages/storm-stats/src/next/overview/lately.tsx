import type { ReactNode } from "react";
import { Panel } from "@shepherdjerred/storm-theme/react";
import { TownLink } from "@shepherdjerred/storm-stats/next/ui/entity-links.tsx";
import { SiteLink } from "@shepherdjerred/storm-stats/next/ui/site-link.tsx";
import { inWords } from "@shepherdjerred/storm-stats/shared/next/pages.ts";
import type { OverviewLatelyResponse } from "@shepherdjerred/storm-stats/shared/next/overview.ts";
import {
  formatCalendarDayLabel,
  formatCount,
} from "@shepherdjerred/storm-stats/shared/format/format.ts";
import {
  formatArenaInSentence,
  formatShardTier,
  withArticle,
} from "@shepherdjerred/storm-stats/shared/format/format-names.ts";
import { Head, Name } from "./parts.tsx";

type Item = OverviewLatelyResponse["items"][number];

function What({ item }: { readonly item: Item }): ReactNode {
  switch (item.kind) {
    case "shard":
      return `forged ${withArticle(inWords(item.material.toLowerCase()).toLowerCase())} to ${formatShardTier(item.tier)}`;
    case "arena":
      return `beat ${formatArenaInSentence(item.arena)}${item.others === 0 ? "" : ` with ${formatCount(item.others, "other")}`}`;
    case "founded":
      return (
        <>
          leads <TownLink name={item.name} />, a new {item.home}
        </>
      );
    case "advancement":
      return `earned ${item.title}`;
  }
}

function DateBox({ day }: { readonly day: string }): ReactNode {
  const [month, date] = formatCalendarDayLabel(day).split(" ");
  return (
    <time className="overviewDate" dateTime={day}>
      <span>{month}</span> <b>{date}</b>
    </time>
  );
}

export function Lately({
  data,
}: {
  readonly data: OverviewLatelyResponse;
}): ReactNode {
  if (data.items.length === 0) return null;
  return (
    <Panel
      title="Lately on The Storm"
      action={<SiteLink href="/adventure#unlocks">See everything</SiteLink>}
    >
      <ul className="overviewList">
        {data.items.map((item) => (
          <li key={item.id} className="overviewRow">
            <DateBox day={item.day} />
            <Head player={item.player} />
            <span>
              <Name player={item.player} /> <What item={item} />
            </span>
          </li>
        ))}
      </ul>
    </Panel>
  );
}
