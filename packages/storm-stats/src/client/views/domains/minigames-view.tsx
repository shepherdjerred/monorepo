import { useId } from "react";
import {
  MinigamesOverviewResponseSchema,
  type MinigamesOverviewResponse,
} from "@shepherdjerred/storm-stats/shared/domain-contracts.ts";
import { useApiQuery } from "@shepherdjerred/storm-stats/client/api.ts";
import { formatInt } from "@shepherdjerred/storm-stats/client/format.ts";
import { renderQueryGate } from "@shepherdjerred/storm-stats/client/components/brand.tsx";
import {
  SearchableTabPanel,
  TabListBar,
  type TabDescriptor,
} from "@shepherdjerred/storm-stats/client/components/tabs.tsx";
import "@shepherdjerred/storm-stats/client/styles/domains.css";
import { FindMe } from "@shepherdjerred/storm-stats/client/components/find-me.tsx";
import { ArenaTabPanel } from "./minigames-arena-panels.tsx";
import { RwfBotsTabPanel } from "./minigames-rwf-matches.tsx";
import { RwfTabPanel } from "./minigames-rwf-panels.tsx";
import { PageHeader } from "@shepherdjerred/storm-stats/client/components/page-header.tsx";

type MinigamesTabId = "rwf" | "bots" | "arena";

function normalizeMinigamesTab(tab: string): MinigamesTabId {
  switch (tab) {
    case "bots":
    case "arena":
      return tab;
    default:
      return "rwf";
  }
}

export function MinigamesView({
  tab,
  onTabChange,
}: {
  readonly tab: string;
  readonly onTabChange: (tab: string) => void;
}) {
  const query = useApiQuery(
    "/api/v1/minigames",
    MinigamesOverviewResponseSchema,
  );
  const activeTab = normalizeMinigamesTab(tab);

  return (
    <div className="stack-lg">
      <PageHeader>
        <div>
          <h1 id="page-heading" tabIndex={-1}>
            Storm Minigames
          </h1>
          <p className="page-subtitle">
            Search &amp; Destroy (RWF) career leaderboards, 24-kit meta, 31-map
            stats, bot TrueSkill rankings, and Mob Arena waves.
          </p>
        </div>
      </PageHeader>

      {renderQueryGate(query, "Loading minigames statistics…", (data) => (
        <FindMe>
          <MinigamesContent
            data={data}
            activeTab={activeTab}
            onTabChange={onTabChange}
          />
        </FindMe>
      ))}
    </div>
  );
}

function MinigamesContent({
  data,
  activeTab,
  onTabChange,
}: {
  readonly data: MinigamesOverviewResponse;
  readonly activeTab: MinigamesTabId;
  readonly onTabChange: (tab: string) => void;
}) {
  const baseId = useId();
  const rwfDomId = `${baseId}-tab-rwf`;
  const botsDomId = `${baseId}-tab-bots`;
  const arenaDomId = `${baseId}-tab-arena`;

  const tabs: readonly TabDescriptor<MinigamesTabId>[] = [
    {
      id: "rwf",
      tabDomId: rwfDomId,
      label: "Search & Destroy",
      badge: formatInt(data.rwfKpis.totalMatches),
    },
    {
      id: "bots",
      tabDomId: botsDomId,
      label: "RWF Bots",
      badge: formatInt(data.rwfBots.length),
    },
    {
      id: "arena",
      tabDomId: arenaDomId,
      label: "Mob Arena & Survival",
      badge: formatInt(data.arenaKpis.totalRuns),
    },
  ];

  return (
    <div className="tabs-container">
      <TabListBar
        ariaLabel="Minigames sections"
        tabs={tabs}
        activeTab={activeTab}
        onSelect={onTabChange}
      />

      <SearchableTabPanel tabDomId={rwfDomId} active={activeTab === "rwf"}>
        <RwfTabPanel data={data} />
      </SearchableTabPanel>

      <SearchableTabPanel tabDomId={botsDomId} active={activeTab === "bots"}>
        <RwfBotsTabPanel bots={data.rwfBots} />
      </SearchableTabPanel>

      <SearchableTabPanel tabDomId={arenaDomId} active={activeTab === "arena"}>
        <ArenaTabPanel data={data} />
      </SearchableTabPanel>
    </div>
  );
}
