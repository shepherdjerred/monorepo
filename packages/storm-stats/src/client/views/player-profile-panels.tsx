import type { ComponentType, ReactNode } from "react";
import { Award, Flame, ScrollText, Sparkles, Wand2 } from "lucide-react";
import {
  STORM_SKILLS,
  STORM_TRACKS,
} from "@shepherdjerred/storm-stats/shared/contract.ts";
import { ADVANCEMENT_TABS } from "@shepherdjerred/storm-stats/shared/ingest-domain-schemas.ts";
import type {
  PlayerGameplayCard,
  PlayerProgressionCard,
} from "@shepherdjerred/storm-stats/shared/player-contract.ts";
import {
  formatAdvancementTab,
  formatCount,
  formatInt,
  formatPercent,
  formatRelativeTime,
  formatShardOutcome,
  formatTitleIdentifier,
  formatTrackLevel,
} from "@shepherdjerred/storm-stats/shared/format/format.ts";
import { ResponsiveTable } from "@shepherdjerred/storm-stats/client/components/sortable-table.tsx";

const CUSTOM_ADV_TOTAL = 148;
const SPELLS_TOTAL = 32;
const COLLECTIONS_TOTAL = 20;
const SKILL_INDEX = new Map<string, number>(STORM_SKILLS.map((s, i) => [s, i]));
const TRACK_INDEX = new Map<string, number>(STORM_TRACKS.map((t, i) => [t, i]));
const ROMAN_TIERS: Readonly<Record<number, string>> = {
  1: "I",
  2: "II",
  3: "III",
  4: "IV",
  5: "V",
};

const EMPTY_PROGRESSION: PlayerProgressionCard = {
  skillXp: {},
  primaryTrack: null,
  highestStormTier: 0,
  discordLinked: false,
  pvpOptIn: false,
  questPoints: 0,
  questCollections: 0,
  questReputations: {},
  dailyBountiesCompleted: 0,
  weeklyBountiesCompleted: 0,
  spellCastsTotal: 0,
  spellsUnlocked: 0,
  spellFociCount: 0,
  spellCastBreakdown: {},
  advancementsStormCount: 0,
  advancementsVanillaCount: 0,
  advancementsByTab: {},
  highestMobLevelSlain: 0,
  recentAdvancements: [],
  recentShardUpgrades: [],
};

type IconComponent = ComponentType<{
  readonly size?: number;
  readonly "aria-hidden"?: boolean | "true";
}>;
export type KvPair = readonly [string, ReactNode, boolean?];
export type KpiSpec = readonly [string, IconComponent, ReactNode, ReactNode];
export type TableRowData = readonly [string, ReactNode, readonly ReactNode[]];

export const kv = (label: string, value: ReactNode, mono = false): KvPair => [
  label,
  value,
  mono,
];
export const kpi = (
  label: string,
  icon: IconComponent,
  value: ReactNode,
  detail: ReactNode,
): KpiSpec => [label, icon, value, detail];
export const row = (
  key: string,
  head: ReactNode,
  cells: readonly ReactNode[],
): TableRowData => [key, head, cells];
export const formatStormTierBadge = (tier: number): string =>
  `Storm Tier ${ROMAN_TIERS[tier] ?? formatInt(tier)}`;

export function KpiGrid({
  ariaLabel,
  items,
}: {
  readonly ariaLabel: string;
  readonly items: readonly KpiSpec[];
}) {
  return (
    <section aria-label={ariaLabel} className="kpi-grid">
      {items.map(([label, icon, value, detail]) => {
        const Icon = icon;
        return (
          <div key={label} className="kpi-card">
            <div className="kpi-label">
              <span>{label}</span>
              <Icon size={16} aria-hidden="true" />
            </div>
            <div className="kpi-value">{value}</div>
            <div className="kpi-detail">{detail}</div>
          </div>
        );
      })}
    </section>
  );
}

export function PanelFrame({
  title,
  subtitle,
  children,
}: {
  readonly title: string;
  readonly subtitle?: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <div className="panel">
      <div className="panel-header">
        <h2>{title}</h2>
        {subtitle === undefined ? null : (
          <span className="panel-subtitle">{subtitle}</span>
        )}
      </div>
      {children}
    </div>
  );
}

export function KvPanel({
  title,
  subtitle,
  items,
}: {
  readonly title: string;
  readonly subtitle?: ReactNode;
  readonly items: readonly KvPair[];
}) {
  return (
    <PanelFrame title={title} subtitle={subtitle}>
      <div className="kv-grid">
        {items.map(([label, value, mono]) => (
          <div key={label} className="kv-item">
            <span className="kv-item-label">{label}</span>
            <span
              className={mono === true ? "kv-item-value mono" : "kv-item-value"}
            >
              {value}
            </span>
          </div>
        ))}
      </div>
    </PanelFrame>
  );
}

function parseHeader(h: string) {
  if (h.startsWith("#")) {
    return { label: h.slice(1), thClass: "num-col", tdClass: "num-col mono" };
  }
  if (h.startsWith("+")) {
    return { label: h.slice(1), thClass: "num-col", tdClass: "num-col" };
  }
  return { label: h, thClass: undefined, tdClass: undefined };
}

export function TablePanel({
  title,
  subtitle,
  emptyText = "No records yet.",
  headers,
  rows,
  compact = true,
}: {
  readonly title: string;
  readonly subtitle?: ReactNode;
  readonly emptyText?: string;
  readonly headers: readonly string[];
  readonly rows: readonly TableRowData[];
  readonly compact?: boolean;
}) {
  const parsed = headers.map((h) => parseHeader(h));
  const cellCols = parsed.slice(1);
  return (
    <PanelFrame title={title} subtitle={subtitle}>
      {rows.length === 0 ? (
        <p className="panel-subtitle">{emptyText}</p>
      ) : (
        <ResponsiveTable caption={title} compact={compact}>
          <thead>
            <tr>
              {parsed.map((col) => (
                <th key={col.label} scope="col" className={col.thClass}>
                  {col.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map(([key, head, cells]) => (
              <tr key={key}>
                <th scope="row">{head}</th>
                {cells.map((cell, idx) => (
                  <td
                    key={`${key}-${cellCols[idx]?.label ?? String(idx)}`}
                    data-label={cellCols[idx]?.label ?? ""}
                    className={cellCols[idx]?.tdClass}
                  >
                    {cell}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </ResponsiveTable>
      )}
    </PanelFrame>
  );
}

const compareCanonical = (
  a: string,
  b: string,
  idx: ReadonlyMap<string, number>,
) =>
  (idx.get(a) ?? Number.MAX_SAFE_INTEGER) -
    (idx.get(b) ?? Number.MAX_SAFE_INTEGER) || a.localeCompare(b);

const shardOutcomeClass = (outcome: string): string =>
  outcome === "shattered"
    ? "pill pill-danger"
    : outcome === "upgraded"
      ? "pill pill-group pill-regular"
      : "pill";

function buildProgressionData(
  gameplay: PlayerGameplayCard | null,
  p: PlayerProgressionCard,
) {
  const fi = formatInt;
  const ft = formatTitleIdentifier;
  const tabItems = ADVANCEMENT_TABS.filter(
    (t) => t !== "vanilla" || (p.advancementsByTab[t] ?? 0) > 0,
  ).map((t) =>
    kv(formatAdvancementTab(t), fi(p.advancementsByTab[t] ?? 0), true),
  );
  const advRows = p.recentAdvancements.slice(0, 12).map((i) =>
    row(i.eventId, i.title, [
      <span key="t" className="pill">
        {formatAdvancementTab(i.tab)}
      </span>,
      formatRelativeTime(i.occurredAt),
    ]),
  );
  const shardRows = p.recentShardUpgrades.slice(0, 12).map((i) =>
    row(i.eventId, ft(i.itemMaterial), [
      <span key="t" className="mono">
        T{fi(i.fromTier)} → T{fi(i.toTier)}
      </span>,
      <span key="o" className={shardOutcomeClass(i.outcome)}>
        {formatShardOutcome(i.outcome)}
      </span>,
      fi(i.shardsSpent),
      formatRelativeTime(i.occurredAt),
    ]),
  );
  const spellRows = Object.entries(p.spellCastBreakdown)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 16)
    .map(([spell, c]) =>
      row(spell, ft(spell), [
        <strong key="c">{fi(c)}</strong>,
        p.spellCastsTotal > 0
          ? formatPercent((c / p.spellCastsTotal) * 100, 1)
          : "—",
      ]),
    );
  const questItems: KvPair[] = [
    kv("Quests Completed", fi(gameplay?.questsCompleted ?? 0)),
    kv("Daily Bounties", fi(p.dailyBountiesCompleted)),
    kv("Weekly Bounties", fi(p.weeklyBountiesCompleted)),
    ...Object.entries(p.questReputations)
      .sort((a, b) => b[1] - a[1])
      .map(([f, rep]) => kv(`${ft(f)} Rep`, fi(rep), true)),
  ];
  return { tabItems, advRows, shardRows, spellRows, questItems };
}

export function PlayerProgressionPanel({
  gameplay,
  progression,
}: {
  readonly gameplay: PlayerGameplayCard | null;
  readonly progression: PlayerProgressionCard | null;
}) {
  if (gameplay === null && progression === null) {
    return (
      <div className="panel">
        <p className="panel-subtitle">
          No Storm progression snapshot has been captured for this player yet.
        </p>
      </div>
    );
  }
  const p = progression ?? EMPTY_PROGRESSION;
  const fi = formatInt;
  const { tabItems, advRows, shardRows, spellRows, questItems } =
    buildProgressionData(gameplay, p);
  const advPct = Math.min(
    100,
    (p.advancementsStormCount / CUSTOM_ADV_TOTAL) * 100,
  );
  const tierText =
    p.highestStormTier > 0
      ? formatStormTierBadge(p.highestStormTier)
      : "Unforged";
  const spellsDetail = `${fi(p.spellsUnlocked)} / ${fi(SPELLS_TOTAL)} unlocked · ${formatCount(p.spellFociCount, "focus", "foci")}`;
  const topSkillName = gameplay?.topSkill ?? null;
  const topSkill =
    topSkillName === null
      ? "—"
      : `${formatTitleIdentifier(topSkillName)} (Lv ${fi(gameplay?.topSkillLevel ?? 0)})`;

  return (
    <div className="stack-lg">
      <KpiGrid
        ariaLabel="Player progression metrics"
        items={[
          kpi(
            "Custom Advancements",
            Award,
            `${fi(p.advancementsStormCount)} / ${fi(CUSTOM_ADV_TOTAL)}`,
            `${formatPercent(advPct, 1)} · ${fi(p.advancementsVanillaCount)} Vanilla`,
          ),
          kpi(
            "Total Skill Power",
            Sparkles,
            fi(gameplay?.powerLevel ?? 0),
            `Signature: ${topSkill}`,
          ),
          kpi(
            "Storm Shards",
            Flame,
            tierText,
            formatCount(shardRows.length, "recent forge"),
          ),
          kpi("Spells Cast", Wand2, fi(p.spellCastsTotal), spellsDetail),
          kpi(
            "Quest Points",
            ScrollText,
            fi(p.questPoints),
            `${fi(gameplay?.questsCompleted ?? 0)} quests · ${fi(p.questCollections)} / ${fi(COLLECTIONS_TOTAL)} collections`,
          ),
        ]}
      />
      <div className="grid-2">
        <KvPanel
          title="Advancements by Tab"
          subtitle={`${fi(p.advancementsStormCount)} / ${fi(CUSTOM_ADV_TOTAL)} Storm · ${fi(p.advancementsVanillaCount)} Vanilla`}
          items={tabItems}
        />
        <TablePanel
          title="Recent Advancement Unlocks"
          subtitle={`Latest ${formatCount(advRows.length, "unlock")}`}
          emptyText="No recent advancement unlocks recorded."
          headers={["Advancement", "Tab", "+When"]}
          rows={advRows}
        />
      </div>
      <SkillsAndTracksSection gameplay={gameplay} progression={p} />
      <div className="grid-2">
        <TablePanel
          title="Storm Shards Forge History"
          subtitle={`Highest: ${p.highestStormTier > 0 ? tierText : "None"}`}
          emptyText="No Storm Shard forge attempts yet."
          headers={["Item", "Tier", "Outcome", "+Shards", "+When"]}
          rows={shardRows}
        />
        <TablePanel
          title="Spells Cast Breakdown (32)"
          subtitle={spellsDetail}
          emptyText="No spell casts recorded yet."
          headers={["Spell", "+Casts", "+Share"]}
          rows={spellRows}
        />
      </div>
      <KvPanel
        title="Quests, Bounties & Faction Reputations"
        subtitle={`${fi(p.questPoints)} pts · ${fi(p.questCollections)} / ${fi(COLLECTIONS_TOTAL)} collections`}
        items={questItems}
      />
    </div>
  );
}

function SkillsAndTracksSection({
  gameplay,
  progression,
}: {
  readonly gameplay: PlayerGameplayCard | null;
  readonly progression: PlayerProgressionCard;
}) {
  const skills = gameplay?.skills ?? {};
  const skillEntries = [
    ...new Set([
      ...STORM_SKILLS,
      ...Object.keys(skills),
      ...Object.keys(progression.skillXp),
    ]),
  ]
    .map((skill) => ({
      skill,
      level: skills[skill] ?? 0,
      xp: progression.skillXp[skill] ?? 0,
    }))
    .sort(
      (a, b) =>
        b.level - a.level || compareCanonical(a.skill, b.skill, SKILL_INDEX),
    );
  const tracks = gameplay?.tracks ?? {};
  const primary = progression.primaryTrack;
  const trackEntries = [...new Set([...STORM_TRACKS, ...Object.keys(tracks)])]
    .map((track) => ({
      track,
      level: tracks[track] ?? 0,
      isPrimary: primary === track,
    }))
    .sort(
      (a, b) =>
        Number(b.isPrimary) - Number(a.isPrimary) ||
        b.level - a.level ||
        compareCanonical(a.track, b.track, TRACK_INDEX),
    );
  const primarySub =
    primary === null
      ? "No primary track selected"
      : `Primary: ${formatTitleIdentifier(primary)}`;

  return (
    <div className="grid-2">
      <PanelFrame
        title={`Skills (${formatInt(skillEntries.length)})`}
        subtitle={`Power Level ${formatInt(gameplay?.powerLevel ?? 0)}`}
      >
        <div className="skills-grid">
          {skillEntries.map((e) => (
            <div key={e.skill} className="skill-tile">
              <div>
                <div>{formatTitleIdentifier(e.skill)}</div>
                <div className="panel-subtitle mono">{formatInt(e.xp)} XP</div>
              </div>
              <span className="pill pill-purple">Lv {formatInt(e.level)}</span>
            </div>
          ))}
        </div>
      </PanelFrame>
      <PanelFrame
        title={`Tracks & Perks (${formatInt(trackEntries.length)})`}
        subtitle={primarySub}
      >
        <div className="share-list">
          {trackEntries.map(({ track, level, isPrimary }) => (
            <div
              key={track}
              className={
                isPrimary ? "skill-tile skill-tile-primary" : "skill-tile"
              }
            >
              <span>
                <strong>{formatTitleIdentifier(track)}</strong>
                {isPrimary ? (
                  <>
                    {" "}
                    <span className="pill pill-group pill-active">Primary</span>
                  </>
                ) : null}
              </span>
              <span
                className={
                  level > 0 ? "pill pill-active" : "pill pill-inactive"
                }
              >
                {formatTrackLevel(level)}
              </span>
            </div>
          ))}
        </div>
      </PanelFrame>
    </div>
  );
}
