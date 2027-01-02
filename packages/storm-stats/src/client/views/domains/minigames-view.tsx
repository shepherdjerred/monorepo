import { useId } from "react";
import {
  MinigamesOverviewResponseSchema,
  RwfMatchDetailResponseSchema,
  type MinigamesOverviewResponse,
} from "@shepherdjerred/storm-stats/shared/domain-contracts.ts";
import { useApiQuery } from "@shepherdjerred/storm-stats/web/api.ts";
import {
  formatInt,
  formatTitleIdentifier,
} from "@shepherdjerred/storm-stats/shared/format/format.ts";
import { boardSearch } from "@shepherdjerred/storm-stats/shared/minigames.ts";
import { SpaLink } from "@shepherdjerred/storm-stats/client/components/spa-link.tsx";
import { useMinigamesLocation } from "./minigames-leaderboard.tsx";
import { renderQueryGate } from "@shepherdjerred/storm-stats/client/components/brand.tsx";
import {
  SearchableTabPanel,
  TabListBar,
  type TabDescriptor,
} from "@shepherdjerred/storm-stats/client/components/tabs.tsx";
import "@shepherdjerred/storm-stats/client/styles/domains.css";
import { FindMe } from "@shepherdjerred/storm-stats/client/components/find-me.tsx";
import { ArenaTabPanel } from "./minigames-arena-panels.tsx";
import { RwfBotsTabPanel } from "./minigames-rwf-bots.tsx";
import { MatchScoreboardTable } from "./minigames-rwf-matches.tsx";
import { RwfTabPanel } from "./minigames-rwf-panels.tsx";
import { PageHeader } from "@shepherdjerred/storm-stats/client/components/page-header.tsx";

import { Duels } from "@shepherdjerred/storm-stats/web/duels.tsx";

type MinigamesTabId = "rwf" | "bots" | "arena" | "duels";

function normalizeMinigamesTab(tab: string): MinigamesTabId {
  switch (tab) {
    case "bots":
    case "duels":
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
  const { query: filters, match } = useMinigamesLocation();
  const params = boardSearch(filters);
  const query = useApiQuery(
    "/api/v1/minigames" + (params.length === 0 ? "" : "?" + params),
    MinigamesOverviewResponseSchema,
    "public",
    { keepPreviousData: true },
  );
  const detail = useApiQuery(
    match === null
      ? null
      : "/api/v1/minigames/rwf/matches/" + encodeURIComponent(match),
    RwfMatchDetailResponseSchema,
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

      {match !== null && (
        <section className="panel">
          <div className="panel-header">
            <h2>Shared match</h2>
            <SpaLink href="/minigames">Close match</SpaLink>
          </div>
          {renderQueryGate(detail, "Loading match scoreboard…", (score) => (
            <>
              <h3>
                {formatTitleIdentifier(score.mapId)} ·{" "}
                {score.winnerTeam === null
                  ? "Draw"
                  : formatTitleIdentifier(score.winnerTeam) + " win"}
              </h3>
              <MatchScoreboardTable detail={score} />
            </>
          ))}
        </section>
      )}
      {renderQueryGate(
        query,
        "Loading minigames statistics…",
        (data, { stale }) => (
          <FindMe>
            <div aria-busy={stale} inert={stale}>
              <MinigamesContent
                data={data}
                activeTab={activeTab}
                onTabChange={onTabChange}
              />
            </div>
          </FindMe>
        ),
      )}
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
  const duelsDomId = `${baseId}-tab-duels`;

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
      id: "duels",
      tabDomId: duelsDomId,
      label: "Duels",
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

      <SearchableTabPanel tabDomId={duelsDomId} active={activeTab === "duels"}>
        {activeTab === "duels" ? <Duels /> : null}
      </SearchableTabPanel>
      <SearchableTabPanel tabDomId={arenaDomId} active={activeTab === "arena"}>
        <ArenaTabPanel data={data} />
      </SearchableTabPanel>
    </div>
  );
}
