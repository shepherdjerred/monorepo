import type {
  ProgressionOverviewResponse,
  VanillaLeaderEntry,
} from "@shepherdjerred/storm-stats/shared/domain-contracts.ts";
import {
  formatDateTime,
  formatDecimal,
  formatInt,
  formatPercent,
  formatRelativeTime,
  formatShardOutcome,
  formatTitleIdentifier,
} from "@shepherdjerred/storm-stats/shared/format/format.ts";
import type { ColumnAccessor } from "@shepherdjerred/storm-stats/client/sort.ts";
import { PlayerRowHeader } from "@shepherdjerred/storm-stats/client/components/brand.tsx";
import {
  ResponsiveTable,
  SortableTh,
  useClientTableSort,
} from "@shepherdjerred/storm-stats/client/components/sortable-table.tsx";
import { formatShardTier, ProgressBar } from "./domain-shared.tsx";

type SpellRow = ProgressionOverviewResponse["topSpells"][number];
type SpellcasterRow = ProgressionOverviewResponse["topSpellcasters"][number];
type QuestLeaderRow = ProgressionOverviewResponse["questLeaders"][number];

const SPELL_ACCESSORS: Readonly<
  Record<"spell" | "totalCasts" | "uniqueCasters", ColumnAccessor<SpellRow>>
> = {
  spell: { kind: "text", getValue: (row) => row.spell },
  totalCasts: { kind: "number", getValue: (row) => row.totalCasts },
  uniqueCasters: { kind: "number", getValue: (row) => row.uniqueCasters },
};

const SPELLCASTER_ACCESSORS: Readonly<
  Record<
    "name" | "spellCastsTotal" | "spellsUnlocked" | "spellFociCount",
    ColumnAccessor<SpellcasterRow>
  >
> = {
  name: { kind: "text", getValue: (row) => row.name },
  spellCastsTotal: { kind: "number", getValue: (row) => row.spellCastsTotal },
  spellsUnlocked: { kind: "number", getValue: (row) => row.spellsUnlocked },
  spellFociCount: { kind: "number", getValue: (row) => row.spellFociCount },
};

const QUEST_LEADER_ACCESSORS: Readonly<
  Record<
    | "name"
    | "questPoints"
    | "questsCompleted"
    | "collectionsCount"
    | "dailyBounties"
    | "weeklyBounties",
    ColumnAccessor<QuestLeaderRow>
  >
> = {
  name: { kind: "text", getValue: (row) => row.name },
  questPoints: { kind: "number", getValue: (row) => row.questPoints },
  questsCompleted: { kind: "number", getValue: (row) => row.questsCompleted },
  collectionsCount: {
    kind: "number",
    getValue: (row) => row.collectionsCount,
  },
  dailyBounties: { kind: "number", getValue: (row) => row.dailyBounties },
  weeklyBounties: { kind: "number", getValue: (row) => row.weeklyBounties },
};

export function ShardsAndSpellsTabPanel({
  data,
}: {
  readonly data: ProgressionOverviewResponse;
}) {
  const spellsSort = useClientTableSort({
    rows: data.topSpells,
    initial: { column: "totalCasts", direction: "descending" },
    accessors: SPELL_ACCESSORS,
    labels: {
      spell: "Spell",
      totalCasts: "Total Casts",
      uniqueCasters: "Unique Casters",
    },
  });

  const castersSort = useClientTableSort({
    rows: data.topSpellcasters,
    initial: { column: "spellCastsTotal", direction: "descending" },
    accessors: SPELLCASTER_ACCESSORS,
    labels: {
      name: "Player",
      spellCastsTotal: "Total Casts",
      spellsUnlocked: "Spells Unlocked",
      spellFociCount: "Spell Foci",
    },
  });

  const orderedTiers = [...data.shardTierCounts].sort(
    (left, right) => left.tier - right.tier,
  );

  return (
    <div className="stack-lg">
      <div className="panel">
        <div className="panel-header">
          <h2>Windmill Altar Tier Breakdown</h2>
          <span className="panel-subtitle">
            Storm Shard upgrade outcomes by target tier (Tier I–V)
          </span>
        </div>
        {orderedTiers.length === 0 ? (
          <p className="panel-subtitle">No Windmill Altar attempts yet.</p>
        ) : (
          <div className="domain-bar-grid">
            {orderedTiers.map((entry) => {
              const attempts = entry.upgraded + entry.failed + entry.shattered;
              const successRate =
                attempts <= 0 ? 0 : (entry.upgraded / attempts) * 100;
              return (
                <div key={entry.tier} className="domain-bar-card">
                  <div className="domain-bar-card-head">
                    <strong>{formatShardTier(entry.tier)}</strong>
                    <span className="mono">
                      {formatPercent(successRate, 1)} forged
                    </span>
                  </div>
                  <ProgressBar ratio={successRate / 100} />
                  <div className="domain-bar-card-meta">
                    Forged: <strong>{formatInt(entry.upgraded)}</strong> ·
                    Failed: <strong>{formatInt(entry.failed)}</strong> ·
                    Shattered: <strong>{formatInt(entry.shattered)}</strong>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <div className="panel">
        <div className="panel-header">
          <h2>Storm Shard Forge Hall of Fame</h2>
          <span className="panel-subtitle">
            Notable altar upgrades, failures, and shatters
          </span>
        </div>
        {data.shardHallOfFame.length === 0 ? (
          <p className="panel-subtitle">
            No Storm Shard forge events recorded yet.
          </p>
        ) : (
          <ResponsiveTable caption="Storm Shard Forge Hall of Fame">
            <thead>
              <tr>
                <th scope="col">Player</th>
                <th scope="col">Item</th>
                <th scope="col">Tier Upgrade</th>
                <th scope="col">Outcome</th>
                <th scope="col" className="num-col">
                  Shards Spent
                </th>
                <th scope="col">When</th>
              </tr>
            </thead>
            <tbody>
              {data.shardHallOfFame.map((item) => (
                <tr key={item.eventId}>
                  <PlayerRowHeader
                    uuid={item.playerUuid}
                    name={item.playerName}
                    skinHash={item.skinHash}
                  />
                  <td data-label="Item">
                    {formatTitleIdentifier(item.itemMaterial)}
                  </td>
                  <td data-label="Tier Upgrade">
                    {formatShardTier(item.fromTier)} →{" "}
                    <strong>{formatShardTier(item.toTier)}</strong>
                  </td>
                  <td data-label="Outcome">
                    <span
                      className={
                        item.outcome === "shattered"
                          ? "pill pill-danger"
                          : item.outcome === "upgraded"
                            ? "pill pill-group pill-regular"
                            : "pill"
                      }
                    >
                      {formatShardOutcome(item.outcome)}
                    </span>
                  </td>
                  <td data-label="Shards Spent" className="num-col">
                    {formatInt(item.shardsSpent)}
                  </td>
                  <td data-label="When" title={formatDateTime(item.occurredAt)}>
                    {formatRelativeTime(item.occurredAt)}
                  </td>
                </tr>
              ))}
            </tbody>
          </ResponsiveTable>
        )}
      </div>

      <div className="grid-2">
        <div className="panel">
          <div className="panel-header">
            <h2>Top Spells Cast</h2>
            <span className="panel-subtitle">Server-wide spell usage</span>
          </div>
          {spellsSort.sortedRows.length === 0 ? (
            <p className="panel-subtitle">No spell casts recorded yet.</p>
          ) : (
            <ResponsiveTable caption="Most cast Storm spells" compact>
              <thead>
                <tr>
                  <SortableTh
                    label="Spell"
                    {...spellsSort.headerProps("spell")}
                  />
                  <SortableTh
                    label="Total Casts"
                    numeric
                    {...spellsSort.headerProps("totalCasts")}
                  />
                  <SortableTh
                    label="Unique Casters"
                    numeric
                    {...spellsSort.headerProps("uniqueCasters")}
                  />
                </tr>
              </thead>
              <tbody>
                {spellsSort.sortedRows.map((row) => (
                  <tr key={row.spell}>
                    <th scope="row">{formatTitleIdentifier(row.spell)}</th>
                    <td data-label="Total Casts" className="num-col">
                      <strong>{formatInt(row.totalCasts)}</strong>
                    </td>
                    <td data-label="Unique Casters" className="num-col">
                      {formatInt(row.uniqueCasters)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </ResponsiveTable>
          )}
        </div>

        <div className="panel">
          <div className="panel-header">
            <h2>Top Spellcasters</h2>
            <span className="panel-subtitle">
              Casts, unlocked spells &amp; foci
            </span>
          </div>
          {castersSort.sortedRows.length === 0 ? (
            <p className="panel-subtitle">No spellcaster profiles yet.</p>
          ) : (
            <ResponsiveTable caption="Top Storm spellcasters" compact>
              <thead>
                <tr>
                  <SortableTh
                    label="Player"
                    {...castersSort.headerProps("name")}
                  />
                  <SortableTh
                    label="Total Casts"
                    numeric
                    {...castersSort.headerProps("spellCastsTotal")}
                  />
                  <SortableTh
                    label="Spells"
                    numeric
                    {...castersSort.headerProps("spellsUnlocked")}
                  />
                  <SortableTh
                    label="Foci"
                    numeric
                    {...castersSort.headerProps("spellFociCount")}
                  />
                </tr>
              </thead>
              <tbody>
                {castersSort.sortedRows.map((row) => (
                  <tr key={row.uuid}>
                    <PlayerRowHeader
                      uuid={row.uuid}
                      name={row.name}
                      skinHash={row.skinHash}
                    />
                    <td data-label="Total Casts" className="num-col">
                      <strong>{formatInt(row.spellCastsTotal)}</strong>
                    </td>
                    <td data-label="Spells" className="num-col">
                      {formatInt(row.spellsUnlocked)}
                    </td>
                    <td data-label="Foci" className="num-col">
                      {formatInt(row.spellFociCount)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </ResponsiveTable>
          )}
        </div>
      </div>
    </div>
  );
}

function VanillaMilestoneCard({
  title,
  metricLabel,
  entries,
  formatValue,
}: {
  readonly title: string;
  readonly metricLabel: string;
  readonly entries: readonly VanillaLeaderEntry[];
  readonly formatValue: (value: number) => string;
}) {
  return (
    <div className="panel">
      <div className="panel-header">
        <h3>{title}</h3>
      </div>
      {entries.length === 0 ? (
        <p className="panel-subtitle">No milestone records yet.</p>
      ) : (
        <ResponsiveTable caption={`${title} leaderboard`} compact>
          <thead>
            <tr>
              <th scope="col">Player</th>
              <th scope="col" className="num-col">
                {metricLabel}
              </th>
            </tr>
          </thead>
          <tbody>
            {entries.map((entry) => (
              <tr key={entry.uuid}>
                <PlayerRowHeader
                  uuid={entry.uuid}
                  name={entry.name}
                  skinHash={entry.skinHash}
                />
                <td data-label={metricLabel} className="num-col">
                  <strong>{formatValue(entry.value)}</strong>
                </td>
              </tr>
            ))}
          </tbody>
        </ResponsiveTable>
      )}
    </div>
  );
}

export function QuestsAndVanillaTabPanel({
  data,
}: {
  readonly data: ProgressionOverviewResponse;
}) {
  const questSort = useClientTableSort({
    rows: data.questLeaders,
    initial: { column: "questPoints", direction: "descending" },
    accessors: QUEST_LEADER_ACCESSORS,
    labels: {
      name: "Player",
      questPoints: "Quest Points",
      questsCompleted: "Completed",
      collectionsCount: "Collections",
      dailyBounties: "Daily",
      weeklyBounties: "Weekly",
    },
  });

  const { vanillaLeaders } = data;

  return (
    <div className="stack-lg">
      <div className="panel">
        <div className="panel-header">
          <h2>Quest Leaders</h2>
          <span className="panel-subtitle">
            Quest points, completions, collections, and bounties
          </span>
        </div>
        {questSort.sortedRows.length === 0 ? (
          <p className="panel-subtitle">No quest progress recorded yet.</p>
        ) : (
          <ResponsiveTable caption="Storm quest leaderboard">
            <thead>
              <tr>
                <SortableTh label="Player" {...questSort.headerProps("name")} />
                <SortableTh
                  label="Quest Points"
                  numeric
                  {...questSort.headerProps("questPoints")}
                />
                <SortableTh
                  label="Completed"
                  numeric
                  {...questSort.headerProps("questsCompleted")}
                />
                <SortableTh
                  label="Collections / 20"
                  numeric
                  {...questSort.headerProps("collectionsCount")}
                />
                <SortableTh
                  label="Daily"
                  numeric
                  {...questSort.headerProps("dailyBounties")}
                />
                <SortableTh
                  label="Weekly"
                  numeric
                  {...questSort.headerProps("weeklyBounties")}
                />
              </tr>
            </thead>
            <tbody>
              {questSort.sortedRows.map((row) => (
                <tr key={row.uuid}>
                  <PlayerRowHeader
                    uuid={row.uuid}
                    name={row.name}
                    skinHash={row.skinHash}
                  />
                  <td data-label="Quest Points" className="num-col">
                    <strong>{formatInt(row.questPoints)}</strong>
                  </td>
                  <td data-label="Completed" className="num-col">
                    {formatInt(row.questsCompleted)}
                  </td>
                  <td data-label="Collections / 20" className="num-col">
                    {formatInt(row.collectionsCount)} / 20
                  </td>
                  <td data-label="Daily" className="num-col">
                    {formatInt(row.dailyBounties)}
                  </td>
                  <td data-label="Weekly" className="num-col">
                    {formatInt(row.weeklyBounties)}
                  </td>
                </tr>
              ))}
            </tbody>
          </ResponsiveTable>
        )}
      </div>

      <section aria-label="Vanilla milestone leaderboards" className="stack-lg">
        <div className="domain-vanilla-grid">
          <VanillaMilestoneCard
            title="Blocks Mined"
            metricLabel="Blocks"
            entries={vanillaLeaders.blocksMined}
            formatValue={formatInt}
          />
          <VanillaMilestoneCard
            title="Ores Mined"
            metricLabel="Ores"
            entries={vanillaLeaders.oresMined}
            formatValue={formatInt}
          />
          <VanillaMilestoneCard
            title="Elytra Distance"
            metricLabel="Distance"
            entries={vanillaLeaders.elytraKm}
            formatValue={(value) => `${formatDecimal(value, 1)} km`}
          />
          <VanillaMilestoneCard
            title="Fish Caught"
            metricLabel="Fish"
            entries={vanillaLeaders.fishCaught}
            formatValue={formatInt}
          />
          <VanillaMilestoneCard
            title="Villager Trades"
            metricLabel="Trades"
            entries={vanillaLeaders.villagerTrades}
            formatValue={formatInt}
          />
        </div>
      </section>
    </div>
  );
}
