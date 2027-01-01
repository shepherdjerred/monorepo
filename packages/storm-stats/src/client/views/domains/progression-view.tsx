import { useId } from "react";
import { Award, Flame, Pickaxe, ScrollText, Sparkles } from "lucide-react";
import {
  ProgressionOverviewResponseSchema,
  type ProgressionOverviewResponse,
} from "@shepherdjerred/storm-stats/shared/domain-contracts.ts";
import { useApiQuery } from "@shepherdjerred/storm-stats/web/api.ts";
import {
  formatCompact,
  formatCount,
  formatInt,
} from "@shepherdjerred/storm-stats/shared/format/format.ts";
import { renderQueryGate } from "@shepherdjerred/storm-stats/client/components/brand.tsx";
import {
  SearchableTabPanel,
  TabListBar,
  type TabDescriptor,
} from "@shepherdjerred/storm-stats/client/components/tabs.tsx";
import "@shepherdjerred/storm-stats/client/styles/domains.css";
import { KpiCard } from "./domain-shared.tsx";
import {
  AdvancementsTabPanel,
  SkillsAndTracksTabPanel,
} from "./progression-panels.tsx";
import {
  QuestsAndVanillaTabPanel,
  ShardsAndSpellsTabPanel,
} from "./progression-shards-quests.tsx";
import { SeasonalEventsPanel } from "./seasonal-panels.tsx";
import { PageHeader } from "@shepherdjerred/storm-stats/client/components/page-header.tsx";

type ProgressionTabId =
  | "advancements"
  | "skills"
  | "shards"
  | "quests"
  | "seasonal";

function normalizeProgressionTab(tab: string): ProgressionTabId {
  switch (tab) {
    case "skills":
    case "shards":
    case "quests":
    case "seasonal":
      return tab;
    default:
      return "advancements";
  }
}

export function ProgressionView({
  tab,
  onTabChange,
}: {
  readonly tab: string;
  readonly onTabChange: (tab: string) => void;
}) {
  const query = useApiQuery(
    "/api/v1/progression",
    ProgressionOverviewResponseSchema,
  );
  const activeTab = normalizeProgressionTab(tab);

  return (
    <div className="stack-lg">
      <PageHeader>
        <div>
          <h1 id="page-heading" tabIndex={-1}>
            Storm Progression
          </h1>
          <p className="page-subtitle">
            Advancements, 11 Storm skills, specialization tracks, Windmill Altar
            Storm Shards, spells, quests, vanilla milestones, and seasonal
            events.
          </p>
        </div>
      </PageHeader>

      {renderQueryGate(query, "Loading Storm progression data…", (data) => (
        <ProgressionContent
          data={data}
          activeTab={activeTab}
          onTabChange={onTabChange}
        />
      ))}
    </div>
  );
}

function ProgressionContent({
  data,
  activeTab,
  onTabChange,
}: {
  readonly data: ProgressionOverviewResponse;
  readonly activeTab: ProgressionTabId;
  readonly onTabChange: (tab: string) => void;
}) {
  const baseId = useId();
  const advDomId = `${baseId}-tab-advancements`;
  const skillsDomId = `${baseId}-tab-skills`;
  const shardsDomId = `${baseId}-tab-shards`;
  const questsDomId = `${baseId}-tab-quests`;
  const seasonalDomId = `${baseId}-tab-seasonal`;

  const tabs: readonly TabDescriptor<ProgressionTabId>[] = [
    {
      id: "advancements",
      tabDomId: advDomId,
      label: "Advancements",
      badge: formatCompact(data.kpis.totalAdvancementsUnlocked),
    },
    {
      id: "skills",
      tabDomId: skillsDomId,
      label: "Skills & Tracks",
    },
    {
      id: "shards",
      tabDomId: shardsDomId,
      label: "Storm Shards & Spells",
      badge: formatCompact(data.kpis.totalShardUpgrades),
    },
    {
      id: "quests",
      tabDomId: questsDomId,
      label: "Quests & Vanilla",
    },
    {
      id: "seasonal",
      tabDomId: seasonalDomId,
      label: "Seasonal Events",
    },
  ];

  const { kpis } = data;

  return (
    <div className="stack-lg">
      <section aria-label="Progression highlights" className="kpi-grid">
        <KpiCard
          label="Total Advancements"
          value={formatInt(kpis.totalAdvancementsUnlocked)}
          detail="Storm & Vanilla unlocks across all players"
          icon={<Award size={16} aria-hidden="true" />}
        />
        <KpiCard
          label="Storm Shards Forged"
          value={formatInt(kpis.totalShardUpgrades)}
          detail={
            <>
              <strong>{formatCount(kpis.stormVForged, "Storm V")}</strong>{" "}
              forged at the Windmill Altar
            </>
          }
          icon={<Flame size={16} aria-hidden="true" />}
        />
        <KpiCard
          label="Total Spell Casts"
          value={formatCompact(kpis.totalSpellCasts)}
          detail={`${formatInt(kpis.totalSpellCasts)} lifetime casts`}
          icon={<Sparkles size={16} aria-hidden="true" />}
        />
        <KpiCard
          label="Total Quest Points"
          value={formatInt(kpis.totalQuestPoints)}
          detail="Earned across quests, collections & bounties"
          icon={<ScrollText size={16} aria-hidden="true" />}
        />
        <KpiCard
          label="Total Blocks Mined"
          value={formatCompact(kpis.totalBlocksMined)}
          detail={`${formatInt(kpis.totalBlocksMined)} vanilla blocks mined`}
          icon={<Pickaxe size={16} aria-hidden="true" />}
        />
      </section>

      <div className="tabs-container">
        <TabListBar
          ariaLabel="Progression sections"
          tabs={tabs}
          activeTab={activeTab}
          onSelect={onTabChange}
        />

        <SearchableTabPanel
          tabDomId={advDomId}
          active={activeTab === "advancements"}
        >
          <AdvancementsTabPanel data={data} />
        </SearchableTabPanel>

        <SearchableTabPanel
          tabDomId={skillsDomId}
          active={activeTab === "skills"}
        >
          <SkillsAndTracksTabPanel data={data} />
        </SearchableTabPanel>

        <SearchableTabPanel
          tabDomId={shardsDomId}
          active={activeTab === "shards"}
        >
          <ShardsAndSpellsTabPanel data={data} />
        </SearchableTabPanel>

        <SearchableTabPanel
          tabDomId={questsDomId}
          active={activeTab === "quests"}
        >
          <QuestsAndVanillaTabPanel data={data} />
        </SearchableTabPanel>

        <SearchableTabPanel
          tabDomId={seasonalDomId}
          active={activeTab === "seasonal"}
        >
          <SeasonalEventsPanel />
        </SearchableTabPanel>
      </div>
    </div>
  );
}
