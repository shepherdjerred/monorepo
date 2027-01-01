import { Award, Gem, Store, Swords } from "lucide-react";
import type { ServerOverviewHighlights } from "@shepherdjerred/storm-stats/shared/contract.ts";
import {
  formatCompact,
  formatInt,
} from "@shepherdjerred/storm-stats/shared/format/format.ts";
import { SpaLink } from "@shepherdjerred/storm-stats/client/components/spa-link.tsx";

export function ServerHighlightsGrid({
  highlights,
}: {
  readonly highlights: ServerOverviewHighlights;
}) {
  return (
    <section aria-label="Server highlights" className="kpi-grid">
      <SpaLink href="/economy" className="kpi-card kpi-card-link">
        <div className="kpi-label">
          <span>Crystals in Circulation</span>
          <Gem size={16} aria-hidden="true" />
        </div>
        <div className="kpi-value">
          {formatCompact(highlights.totalCrystalsInCirculation)}
        </div>
        <div className="kpi-detail">
          {formatInt(highlights.totalCrystalsInCirculation)} total · Economy
          &amp; Towns
        </div>
      </SpaLink>

      <SpaLink href="/economy?tab=market" className="kpi-card kpi-card-link">
        <div className="kpi-label">
          <span>Active Chest Shops</span>
          <Store size={16} aria-hidden="true" />
        </div>
        <div className="kpi-value">
          {formatInt(highlights.activeChestShops)}
        </div>
        <div className="kpi-detail">Live storefronts · Browse Market</div>
      </SpaLink>

      <SpaLink href="/minigames" className="kpi-card kpi-card-link">
        <div className="kpi-label">
          <span>Search &amp; Destroy Matches</span>
          <Swords size={16} aria-hidden="true" />
        </div>
        <div className="kpi-value">{formatInt(highlights.totalRwfMatches)}</div>
        <div className="kpi-detail">Recorded matches · Minigames</div>
      </SpaLink>

      <SpaLink href="/progression" className="kpi-card kpi-card-link">
        <div className="kpi-label">
          <span>Advancements Unlocked</span>
          <Award size={16} aria-hidden="true" />
        </div>
        <div className="kpi-value">
          {formatInt(highlights.totalAdvancementsUnlocked)}
        </div>
        <div className="kpi-detail">
          <strong>{formatInt(highlights.totalStormShardsUpgraded)}</strong>{" "}
          Storm Shards forged · Progression
        </div>
      </SpaLink>
    </section>
  );
}
