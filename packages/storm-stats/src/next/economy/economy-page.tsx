import type { ReactNode } from "react";
import { Loaded } from "@shepherdjerred/loaded";
import { Panel, StatTiles } from "@shepherdjerred/storm-theme/react";
import { PageHeader } from "@shepherdjerred/storm-stats/next/ui/page-header.tsx";
import {
  SideNavLayout,
  sectionGroup,
  useCurrentSection,
} from "@shepherdjerred/storm-stats/next/ui/page-sections.tsx";
import { QueryRegion } from "@shepherdjerred/storm-stats/next/ui/query-region.tsx";
import {
  ECONOMY_FLOWS_API_PATH,
  ECONOMY_MARKET_API_PATH,
  ECONOMY_WEALTH_API_PATH,
  EconomyFlowsResponseSchema,
  EconomyMarketResponseSchema,
  EconomyWealthResponseSchema,
  type EconomyFlowsResponse,
  type EconomyMarketResponse,
  type EconomyWealthResponse,
} from "@shepherdjerred/storm-stats/shared/next/economy.ts";
import { useApiQuery } from "@shepherdjerred/storm-stats/web/api.ts";
import { formatInt } from "@shepherdjerred/storm-stats/web/format.ts";
import { inRange, totals } from "./flow-data.ts";
import { FlowPanels, periodName, useFlowFilters } from "./flows.tsx";
import { Market } from "./market.tsx";
import { Prices } from "./prices.tsx";
import { economySections } from "./sections.ts";
import { Wealth } from "./wealth.tsx";
import "./economy.css";

/** Each tile appears once the read it comes from has something to say. */
function TopNumbers({
  flows,
  wealth,
  market,
}: {
  readonly flows: EconomyFlowsResponse | undefined;
  readonly wealth: EconomyWealthResponse | undefined;
  readonly market: EconomyMarketResponse | undefined;
}): ReactNode {
  const { range } = useFlowFilters();
  const tiles = [];
  if (wealth !== undefined && wealth.held > 0)
    tiles.push({
      key: "held",
      value: formatInt(wealth.held),
      label: "crystals held by players",
    });
  if (flows !== undefined && flows.days !== null) {
    const { earned, spent } = totals(inRange(flows, range).flows);
    tiles.push({
      key: "net",
      value: `${earned > spent ? "+" : ""}${formatInt(earned - spent)}`,
      label: `net change, ${periodName(flows, range)}`,
    });
  }
  if (market !== undefined) {
    tiles.push({
      key: "trades",
      value: formatInt(market.trades),
      label: `shop trades in ${String(market.windowDays)} days`,
    });
    if (market.chestShops !== null)
      tiles.push({
        key: "chests",
        value: formatInt(market.chestShops),
        label: "chest shops opened in 2026",
      });
  }
  if (tiles.length === 0) return null;
  return (
    <Panel>
      <StatTiles items={tiles} />
    </Panel>
  );
}

const EARNING = [
  {
    label: "Crystals",
    href: "https://docs.ts-mc.net/trading/crystals/",
  },
  {
    label: "Daily and weekly quests",
    href: "https://docs.ts-mc.net/adventures/daily-and-weekly-quests/",
  },
  {
    label: "Skill milestones",
    href: "https://docs.ts-mc.net/progression/skills/",
  },
  {
    label: "Your own chest shop",
    href: "https://docs.ts-mc.net/trading/shops/",
  },
  {
    label: "Seasonal events",
    href: "https://docs.ts-mc.net/adventures/seasonal-events/",
  },
];

export function EconomyPage() {
  const current = useCurrentSection(economySections)?.id ?? null;
  const flows = useApiQuery(ECONOMY_FLOWS_API_PATH, EconomyFlowsResponseSchema);
  const wealth = useApiQuery(
    ECONOMY_WEALTH_API_PATH,
    EconomyWealthResponseSchema,
  );
  const market = useApiQuery(
    ECONOMY_MARKET_API_PATH,
    EconomyMarketResponseSchema,
  );
  const { links } = sectionGroup("/economy", economySections);
  const shows = (id: (typeof economySections)[number]["id"]) =>
    current === null || current === id;
  return (
    <>
      <PageHeader title="Economy" />
      <SideNavLayout
        title="Economy"
        groups={[
          { links: [...links, { href: "/items", label: "Item prices" }] },
          { label: "Earning crystals", links: EARNING },
        ]}
      >
        <TopNumbers
          flows={Loaded.getOrElse(flows.state, undefined)}
          wealth={Loaded.getOrElse(wealth.state, undefined)}
          market={Loaded.getOrElse(market.state, undefined)}
        />
        {shows("flows") ? (
          <div id="flows" className="statsRegion">
            <QueryRegion query={flows} label="Loading crystals in and out">
              {(data) => <FlowPanels data={data} />}
            </QueryRegion>
          </div>
        ) : null}
        {shows("market") ? (
          <QueryRegion query={market} label="Loading prices">
            {(data) => <Prices lines={data.prices} />}
          </QueryRegion>
        ) : null}
        {shows("holders") ? (
          <QueryRegion query={wealth} label="Loading who holds crystals">
            {(data) => <Wealth data={data} />}
          </QueryRegion>
        ) : null}
        {shows("market") ? (
          <QueryRegion query={market} label="Loading the market">
            {(data) => <Market data={data} />}
          </QueryRegion>
        ) : null}
      </SideNavLayout>
    </>
  );
}
