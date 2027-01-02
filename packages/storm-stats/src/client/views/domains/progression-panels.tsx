import { useState } from "react";
import {
  STORM_SKILLS,
  STORM_TRACKS,
  type StormSkill,
} from "@shepherdjerred/storm-stats/shared/contract.ts";
import { ADVANCEMENT_TABS } from "@shepherdjerred/storm-stats/shared/ingest-domain-schemas.ts";
import type { ProgressionOverviewResponse } from "@shepherdjerred/storm-stats/shared/domain-contracts.ts";
import {
  formatAdvancementTab,
  formatCount,
  formatDateTime,
  formatDecimal,
  formatInt,
  formatRelativeTime,
  formatTitleIdentifier,
  formatTrackLevel,
} from "@shepherdjerred/storm-stats/shared/format/format.ts";
import type { ColumnAccessor } from "@shepherdjerred/storm-stats/client/sort.ts";
import { PlayerRowHeader } from "@shepherdjerred/storm-stats/client/components/brand.tsx";
import {
  ResponsiveTable,
  SortableTh,
  useClientTableSort,
} from "@shepherdjerred/storm-stats/client/components/sortable-table.tsx";
import { ProgressBar } from "./domain-shared.tsx";

type AdvLeaderRow = ProgressionOverviewResponse["advancementLeaders"][number];
type SkillLeaderRow =
  ProgressionOverviewResponse["skillsByCategory"][string][number];
type TrackMasterRow = ProgressionOverviewResponse["trackMasters"][number];

const ADV_LEADER_ACCESSORS: Readonly<
  Record<
    "name" | "stormCount" | "vanillaCount" | "totalCount",
    ColumnAccessor<AdvLeaderRow>
  >
> = {
  name: { kind: "text", getValue: (row) => row.name },
  stormCount: { kind: "number", getValue: (row) => row.stormCount },
  vanillaCount: { kind: "number", getValue: (row) => row.vanillaCount },
  totalCount: { kind: "number", getValue: (row) => row.totalCount },
};

const SKILL_LEADER_ACCESSORS: Readonly<
  Record<"name" | "level" | "xp", ColumnAccessor<SkillLeaderRow>>
> = {
  name: { kind: "text", getValue: (row) => row.name },
  level: { kind: "number", getValue: (row) => row.level },
  xp: { kind: "number", getValue: (row) => row.xp },
};

const TRACK_MASTER_ACCESSORS: Readonly<
  Record<
    "name" | "primaryTrack" | "totalTrackLevels",
    ColumnAccessor<TrackMasterRow>
  >
> = {
  name: { kind: "text", getValue: (row) => row.name },
  primaryTrack: { kind: "text", getValue: (row) => row.primaryTrack ?? "" },
  totalTrackLevels: { kind: "number", getValue: (row) => row.totalTrackLevels },
};

const KNOWN_ADV_TABS = new Set<string>(ADVANCEMENT_TABS);

export function AdvancementsTabPanel({
  data,
}: {
  readonly data: ProgressionOverviewResponse;
}) {
  const { sortedRows, headerProps } = useClientTableSort({
    rows: data.advancementLeaders,
    initial: { column: "totalCount", direction: "descending" },
    accessors: ADV_LEADER_ACCESSORS,
    labels: {
      name: "Player",
      stormCount: "Storm",
      vanillaCount: "Vanilla",
      totalCount: "Total",
    },
  });

  const summaryByTab = new Map(
    data.advancementTabSummary.map((entry) => [entry.tab, entry]),
  );
  const orderedTabs = [
    ...ADVANCEMENT_TABS.map(
      (tab) =>
        summaryByTab.get(tab) ?? {
          tab,
          playersWithProgress: 0,
          avgUnlocked: 0,
          totalUnlocked: 0,
        },
    ),
    ...data.advancementTabSummary.filter(
      (entry) => !KNOWN_ADV_TABS.has(entry.tab),
    ),
  ];
  const maxUnlocked = Math.max(
    1,
    ...orderedTabs.map((entry) => entry.totalUnlocked),
  );

  return (
    <div className="stack-lg">
      <div className="panel">
        <div className="panel-header">
          <h2>Storm &amp; Vanilla Advancement Tabs</h2>
          <span className="panel-subtitle">
            Total unlocks and average progress per category
          </span>
        </div>
        <div className="domain-bar-grid">
          {orderedTabs.map((entry) => (
            <div key={entry.tab} className="domain-bar-card">
              <div className="domain-bar-card-head">
                <strong>{formatAdvancementTab(entry.tab)}</strong>
                <span className="mono">{formatInt(entry.totalUnlocked)}</span>
              </div>
              <ProgressBar ratio={entry.totalUnlocked / maxUnlocked} />
              <div className="domain-bar-card-meta">
                {formatCount(entry.playersWithProgress, "player")} · avg{" "}
                <strong>{formatDecimal(entry.avgUnlocked, 1)}</strong> unlocked
              </div>
            </div>
          ))}
        </div>
      </div>

      <div className="grid-2">
        <div className="panel">
          <div className="panel-header">
            <h2>Top Completionists</h2>
            <span className="panel-subtitle">
              Storm custom + Vanilla advancements
            </span>
          </div>
          {sortedRows.length === 0 ? (
            <p className="panel-subtitle">
              No advancement unlocks recorded yet.
            </p>
          ) : (
            <ResponsiveTable caption="Top advancement completionists" compact>
              <thead>
                <tr>
                  <SortableTh label="Player" {...headerProps("name")} />
                  <SortableTh
                    label="Storm"
                    numeric
                    {...headerProps("stormCount")}
                  />
                  <SortableTh
                    label="Vanilla"
                    numeric
                    {...headerProps("vanillaCount")}
                  />
                  <SortableTh
                    label="Total"
                    numeric
                    {...headerProps("totalCount")}
                  />
                </tr>
              </thead>
              <tbody>
                {sortedRows.map((row) => (
                  <tr key={row.uuid}>
                    <PlayerRowHeader
                      uuid={row.uuid}
                      name={row.name}
                      skinHash={row.skinHash}
                    />
                    <td data-label="Storm" className="num-col">
                      {formatInt(row.stormCount)}
                    </td>
                    <td data-label="Vanilla" className="num-col">
                      {formatInt(row.vanillaCount)}
                    </td>
                    <td data-label="Total" className="num-col">
                      <strong>{formatInt(row.totalCount)}</strong>
                    </td>
                  </tr>
                ))}
              </tbody>
            </ResponsiveTable>
          )}
        </div>

        <div className="panel">
          <div className="panel-header">
            <h2>Recent Advancement Unlocks</h2>
            <span className="panel-subtitle">
              Latest Storm &amp; Vanilla milestones
            </span>
          </div>
          {data.recentAdvancements.length === 0 ? (
            <p className="panel-subtitle">No recent advancement unlocks.</p>
          ) : (
            <ResponsiveTable caption="Recent advancement unlocks" compact>
              <thead>
                <tr>
                  <th scope="col">Player</th>
                  <th scope="col">Advancement</th>
                  <th scope="col">Tab</th>
                  <th scope="col">Unlocked</th>
                </tr>
              </thead>
              <tbody>
                {data.recentAdvancements.map((item) => (
                  <tr key={item.eventId}>
                    <PlayerRowHeader
                      uuid={item.playerUuid}
                      name={item.playerName}
                      skinHash={item.skinHash}
                    />
                    <td data-label="Advancement">
                      <strong>{item.title}</strong>
                    </td>
                    <td data-label="Tab">
                      <span
                        className={
                          item.namespace === "thestorm"
                            ? "pill pill-group pill-active"
                            : "pill"
                        }
                      >
                        {formatAdvancementTab(item.tab)}
                      </span>
                    </td>
                    <td
                      data-label="Unlocked"
                      title={formatDateTime(item.occurredAt)}
                    >
                      {formatRelativeTime(item.occurredAt)}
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

export function SkillsAndTracksTabPanel({
  data,
}: {
  readonly data: ProgressionOverviewResponse;
}) {
  const [selectedSkill, setSelectedSkill] = useState<StormSkill>(
    STORM_SKILLS[0],
  );
  const top15 = (data.skillsByCategory[selectedSkill] ?? []).slice(0, 15);

  const skillSort = useClientTableSort({
    rows: top15,
    initial: { column: "level", direction: "descending" },
    accessors: SKILL_LEADER_ACCESSORS,
    labels: { name: "Player", level: "Level", xp: "XP" },
  });

  const masterSort = useClientTableSort({
    rows: data.trackMasters,
    initial: { column: "totalTrackLevels", direction: "descending" },
    accessors: TRACK_MASTER_ACCESSORS,
    labels: {
      name: "Player",
      primaryTrack: "Primary Track",
      totalTrackLevels: "Total Levels",
    },
  });

  const maxTrackPlayers = Math.max(
    1,
    ...data.trackDistribution.map((entry) => entry.players),
  );

  return (
    <div className="stack-lg">
      <div className="panel">
        <div className="panel-header">
          <h2>Storm Skills Leaderboard</h2>
          <span className="panel-subtitle">
            Top 15 players in {formatTitleIdentifier(selectedSkill)}
          </span>
        </div>

        <div
          className="domain-filter-row"
          role="group"
          aria-label="Filter by Storm skill"
        >
          <span className="domain-filter-label">Skill:</span>
          {STORM_SKILLS.map((skill) => (
            <button
              key={skill}
              type="button"
              className="domain-filter-pill"
              aria-pressed={selectedSkill === skill}
              onClick={() => {
                setSelectedSkill(skill);
              }}
            >
              {formatTitleIdentifier(skill)}
            </button>
          ))}
        </div>

        {skillSort.sortedRows.length === 0 ? (
          <p className="panel-subtitle">
            No leaderboard snapshots recorded for{" "}
            {formatTitleIdentifier(selectedSkill)} yet.
          </p>
        ) : (
          <ResponsiveTable
            caption={`Top ${formatTitleIdentifier(selectedSkill)} players`}
            compact
          >
            <thead>
              <tr>
                <SortableTh label="Player" {...skillSort.headerProps("name")} />
                <SortableTh
                  label="Level"
                  numeric
                  {...skillSort.headerProps("level")}
                />
                <SortableTh
                  label="XP"
                  numeric
                  {...skillSort.headerProps("xp")}
                />
              </tr>
            </thead>
            <tbody>
              {skillSort.sortedRows.map((row) => (
                <tr key={row.uuid}>
                  <PlayerRowHeader
                    uuid={row.uuid}
                    name={row.name}
                    skinHash={row.skinHash}
                  />
                  <td data-label="Level" className="num-col">
                    <strong>{formatInt(row.level)}</strong>
                  </td>
                  <td data-label="XP" className="num-col">
                    {formatInt(row.xp)}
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
            <h2>Track Distribution</h2>
            <span className="panel-subtitle">
              Specializations &amp; Tier V mastery
            </span>
          </div>
          {data.trackDistribution.length === 0 ? (
            <p className="panel-subtitle">No track distribution data yet.</p>
          ) : (
            <div className="stack-lg">
              <div className="domain-bar-grid">
                {data.trackDistribution.map((entry) => (
                  <div key={entry.track} className="domain-bar-card">
                    <div className="domain-bar-card-head">
                      <strong>{formatTitleIdentifier(entry.track)}</strong>
                      <span className="mono">{formatInt(entry.players)}</span>
                    </div>
                    <ProgressBar ratio={entry.players / maxTrackPlayers} />
                    <div className="domain-bar-card-meta">
                      Primary: <strong>{formatInt(entry.primaryCount)}</strong>{" "}
                      · Tier V Masters:{" "}
                      <strong>{formatInt(entry.tierVCount)}</strong>
                    </div>
                  </div>
                ))}
              </div>
              <ResponsiveTable
                caption="Storm track distribution summary"
                compact
              >
                <thead>
                  <tr>
                    <th scope="col">Track</th>
                    <th scope="col" className="num-col">
                      Players
                    </th>
                    <th scope="col" className="num-col">
                      Primary Track
                    </th>
                    <th scope="col" className="num-col">
                      Tier V Masters
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {data.trackDistribution.map((entry) => (
                    <tr key={entry.track}>
                      <th scope="row">{formatTitleIdentifier(entry.track)}</th>
                      <td data-label="Players" className="num-col">
                        {formatInt(entry.players)}
                      </td>
                      <td data-label="Primary Track" className="num-col">
                        {formatInt(entry.primaryCount)}
                      </td>
                      <td data-label="Tier V Masters" className="num-col">
                        <strong>{formatInt(entry.tierVCount)}</strong>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </ResponsiveTable>
            </div>
          )}
        </div>

        <div className="panel">
          <div className="panel-header">
            <h2>Track Masters</h2>
            <span className="panel-subtitle">
              Highest combined specialization levels
            </span>
          </div>
          {masterSort.sortedRows.length === 0 ? (
            <p className="panel-subtitle">No track masters recorded yet.</p>
          ) : (
            <ResponsiveTable caption="Storm track masters leaderboard" compact>
              <thead>
                <tr>
                  <SortableTh
                    label="Player"
                    {...masterSort.headerProps("name")}
                  />
                  <SortableTh
                    label="Primary Track"
                    {...masterSort.headerProps("primaryTrack")}
                  />
                  <SortableTh
                    label="Total Levels"
                    numeric
                    {...masterSort.headerProps("totalTrackLevels")}
                  />
                  <th scope="col">Tracks</th>
                </tr>
              </thead>
              <tbody>
                {masterSort.sortedRows.map((row) => (
                  <tr key={row.uuid}>
                    <PlayerRowHeader
                      uuid={row.uuid}
                      name={row.name}
                      skinHash={row.skinHash}
                    />
                    <td data-label="Primary Track">
                      {row.primaryTrack === null ? (
                        "—"
                      ) : (
                        <span className="pill">
                          {formatTitleIdentifier(row.primaryTrack)}
                        </span>
                      )}
                    </td>
                    <td data-label="Total Levels" className="num-col">
                      <strong>{formatInt(row.totalTrackLevels)}</strong>
                    </td>
                    <td data-label="Tracks">
                      <div className="domain-track-pills">
                        {STORM_TRACKS.map((track) => {
                          const level = row.tracks[track] ?? 0;
                          return level <= 0 ? null : (
                            <span key={track} className="pill">
                              {formatTitleIdentifier(track)}{" "}
                              {formatTrackLevel(level).replace("Level ", "")}
                            </span>
                          );
                        })}
                      </div>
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
