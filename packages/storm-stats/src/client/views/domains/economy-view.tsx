import { useId } from "react";
import { Coins, Compass, Gem, Store } from "lucide-react";
import {
  EconomyOverviewResponseSchema,
  type EconomyOverviewResponse,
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
  EconomyBalancesTabPanel,
  EconomyMarketTabPanel,
} from "./economy-panels.tsx";
import { EconomyLedgerTabPanel } from "./economy-ledger.tsx";
import {
  CreativePlotsTabPanel,
  TownsAndCampsTabPanel,
} from "./economy-world-panels.tsx";
import { PageHeader } from "@shepherdjerred/storm-stats/client/components/page-header.tsx";

type EconomyTabId = "market" | "balances" | "ledger" | "towns" | "creative";

function normalizeEconomyTab(tab: string): EconomyTabId {
  switch (tab) {
    case "balances":
    case "ledger":
    case "towns":
    case "creative":
      return tab;
    default:
      return "market";
  }
}

export function EconomyView({
  tab,
  onTabChange,
}: {
  readonly tab: string;
  readonly onTabChange: (tab: string) => void;
}) {
  const query = useApiQuery("/api/v1/economy", EconomyOverviewResponseSchema);
  const activeTab = normalizeEconomyTab(tab);

  return (
    <div className="stack-lg">
      <PageHeader>
        <div>
          <h1 id="page-heading" tabIndex={-1}>
            Economy, Towns &amp; Creative
          </h1>
          <p className="page-subtitle">
            Crystal circulation, daily faucets &amp; sinks, shop trading, Towns
            &amp; Camps, Stargate networks, and Creative plots.
          </p>
        </div>
      </PageHeader>

      {renderQueryGate(
        query,
        "Loading economy and world directory…",
        (data) => (
          <EconomyContent
            data={data}
            activeTab={activeTab}
            onTabChange={onTabChange}
          />
        ),
      )}
    </div>
  );
}

function EconomyContent({
  data,
  activeTab,
  onTabChange,
}: {
  readonly data: EconomyOverviewResponse;
  readonly activeTab: EconomyTabId;
  readonly onTabChange: (tab: string) => void;
}) {
  const baseId = useId();
  const marketDomId = `${baseId}-tab-market`;
  const balancesDomId = `${baseId}-tab-balances`;
  const ledgerDomId = `${baseId}-tab-ledger`;
  const townsDomId = `${baseId}-tab-towns`;
  const creativeDomId = `${baseId}-tab-creative`;

  const { supply } = data;

  const tabs: readonly TabDescriptor<EconomyTabId>[] = [
    {
      id: "market",
      tabDomId: marketDomId,
      label: "Market",
    },
    {
      id: "balances",
      tabDomId: balancesDomId,
      label: "Balances",
    },
    {
      id: "ledger",
      tabDomId: ledgerDomId,
      label: "Ledger",
    },
    {
      id: "towns",
      tabDomId: townsDomId,
      label: "Towns & Camps",
      badge: formatInt(supply.totalTowns + supply.totalCamps),
    },
    {
      id: "creative",
      tabDomId: creativeDomId,
      label: "Creative Plots",
      badge: formatInt(supply.totalCreativePlots),
    },
  ];

  return (
    <div className="stack-lg">
      <section aria-label="Economy supply overview" className="kpi-grid">
        <KpiCard
          label="Player Crystals"
          value={formatCompact(supply.totalPlayerCrystals)}
          detail={`${formatInt(supply.totalPlayerCrystals)} crystals held by players`}
          icon={<Gem size={16} aria-hidden="true" />}
        />
        <KpiCard
          label="Town Treasuries"
          value={formatCompact(supply.totalTownCrystals)}
          detail={
            <>
              <strong>{formatCount(supply.totalTowns, "town")}</strong> ·{" "}
              <strong>{formatCount(supply.totalCamps, "camp")}</strong>
            </>
          }
          icon={<Compass size={16} aria-hidden="true" />}
        />
        <KpiCard
          label="RWF Credits"
          value={formatCompact(supply.totalRwfCredits)}
          detail={`${formatInt(supply.totalRwfCredits)} Search & Destroy credits`}
          icon={<Coins size={16} aria-hidden="true" />}
        />
        <KpiCard
          label="Active Chest Shops"
          value={formatInt(supply.activeChestShops)}
          detail={
            <>
              <strong>
                {formatCount(supply.totalStargates, "public or town stargate")}
              </strong>{" "}
              ·{" "}
              <strong>
                {formatCount(supply.totalCreativePlots, "creative plot")}
              </strong>
            </>
          }
          icon={<Store size={16} aria-hidden="true" />}
        />
      </section>

      <div className="tabs-container">
        <TabListBar
          ariaLabel="Economy sections"
          tabs={tabs}
          activeTab={activeTab}
          onSelect={onTabChange}
        />

        <SearchableTabPanel
          tabDomId={marketDomId}
          active={activeTab === "market"}
        >
          <EconomyMarketTabPanel data={data} />
        </SearchableTabPanel>
        <SearchableTabPanel
          tabDomId={balancesDomId}
          active={activeTab === "balances"}
        >
          <EconomyBalancesTabPanel data={data} />
        </SearchableTabPanel>
        <SearchableTabPanel
          tabDomId={ledgerDomId}
          active={activeTab === "ledger"}
        >
          <EconomyLedgerTabPanel data={data} />
        </SearchableTabPanel>

        <SearchableTabPanel
          tabDomId={townsDomId}
          active={activeTab === "towns"}
        >
          <TownsAndCampsTabPanel data={data} />
        </SearchableTabPanel>

        <SearchableTabPanel
          tabDomId={creativeDomId}
          active={activeTab === "creative"}
        >
          <CreativePlotsTabPanel data={data} />
        </SearchableTabPanel>
      </div>
    </div>
  );
}
