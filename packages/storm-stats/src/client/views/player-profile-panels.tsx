import { Compass, Gem, Skull, Sparkles, Swords, Trophy } from "lucide-react";
import {
  STORM_SKILLS,
  STORM_TRACKS,
} from "@shepherdjerred/storm-stats/shared/contract.ts";
import type {
  PlayerCombatSummary,
  PlayerGameplayCard,
} from "@shepherdjerred/storm-stats/shared/player-contract.ts";
import {
  formatArenaLabel,
  formatCount,
  formatCredits,
  formatCrystals,
  formatDecimal,
  formatInt,
  formatKdr,
  formatRelativeTime,
  formatTitleIdentifier,
  formatTrackLevel,
} from "@shepherdjerred/storm-stats/client/format.ts";
import { ShareBreakdownPanel } from "@shepherdjerred/storm-stats/client/components/charts-matrix.tsx";
import { CombatFeedTable } from "@shepherdjerred/storm-stats/client/components/combat-feed-table.tsx";

const CANONICAL_SKILL_INDEX = new Map<string, number>(
  STORM_SKILLS.map((skill, idx) => [skill, idx]),
);

const CANONICAL_TRACK_INDEX = new Map<string, number>(
  STORM_TRACKS.map((track, idx) => [track, idx]),
);

function buildSortedSkillEntries(
  skills: Readonly<Record<string, number>>,
): { readonly skill: string; readonly level: number }[] {
  const keys = new Set<string>([...STORM_SKILLS, ...Object.keys(skills)]);
  const entries = [...keys].map((skill) => ({
    skill,
    level: skills[skill] ?? 0,
  }));
  entries.sort((left, right) => {
    if (right.level !== left.level) {
      return right.level - left.level;
    }
    const leftIdx =
      CANONICAL_SKILL_INDEX.get(left.skill) ?? Number.MAX_SAFE_INTEGER;
    const rightIdx =
      CANONICAL_SKILL_INDEX.get(right.skill) ?? Number.MAX_SAFE_INTEGER;
    return leftIdx - rightIdx || left.skill.localeCompare(right.skill);
  });
  return entries;
}

function buildSortedTrackEntries(
  tracks: Readonly<Record<string, number>>,
): { readonly track: string; readonly level: number }[] {
  const keys = new Set<string>([...STORM_TRACKS, ...Object.keys(tracks)]);
  const entries = [...keys].map((track) => ({
    track,
    level: tracks[track] ?? 0,
  }));
  entries.sort((left, right) => {
    if (right.level !== left.level) {
      return right.level - left.level;
    }
    const leftIdx =
      CANONICAL_TRACK_INDEX.get(left.track) ?? Number.MAX_SAFE_INTEGER;
    const rightIdx =
      CANONICAL_TRACK_INDEX.get(right.track) ?? Number.MAX_SAFE_INTEGER;
    return leftIdx - rightIdx || left.track.localeCompare(right.track);
  });
  return entries;
}

function formatCampOrTownDetail(gameplay: PlayerGameplayCard): string {
  if (gameplay.townName === null) {
    return "No camp or town";
  }
  const homeKind = gameplay.townKind === "camp" ? "Camp" : "Town";
  const rolePart =
    gameplay.townRole === null
      ? ""
      : ` · ${formatTitleIdentifier(gameplay.townRole)}`;
  return `${homeKind}${rolePart} · ${formatCount(gameplay.townClaims, "chunk")}`;
}

export function PlayerGameplayPanel({
  gameplay,
}: {
  readonly gameplay: PlayerGameplayCard | null;
}) {
  if (gameplay === null) {
    return (
      <div className="panel">
        <p className="panel-subtitle">
          No Storm plugin gameplay snapshot has been captured for this player
          yet.
        </p>
      </div>
    );
  }

  const skillEntries = buildSortedSkillEntries(gameplay.skills);
  const trackEntries = buildSortedTrackEntries(gameplay.tracks);
  const arenaEntries = Object.entries(gameplay.arenaBestWaves);
  arenaEntries.sort((left, right) => right[1] - left[1]);

  return (
    <div className="stack-lg">
      <section aria-label="Player gameplay metrics" className="kpi-grid">
        <div className="kpi-card">
          <div className="kpi-label">
            <span>Crystal Balance</span>
            <Gem size={16} aria-hidden="true" />
          </div>
          <div className="kpi-value">{formatCrystals(gameplay.crystals)}</div>
          <div className="kpi-detail">
            Snapshot {formatRelativeTime(gameplay.capturedAt)}
          </div>
        </div>

        <div className="kpi-card">
          <div className="kpi-label">
            <span>Camp &amp; Town</span>
            <Compass size={16} aria-hidden="true" />
          </div>
          <div className="kpi-value">{gameplay.townName ?? "Wilderness"}</div>
          <div className="kpi-detail">{formatCampOrTownDetail(gameplay)}</div>
        </div>

        <div className="kpi-card">
          <div className="kpi-label">
            <span>Total Skill Power</span>
            <Sparkles size={16} aria-hidden="true" />
          </div>
          <div className="kpi-value">{formatInt(gameplay.powerLevel)}</div>
          <div className="kpi-detail">
            Signature:{" "}
            <strong>
              {gameplay.topSkill === null
                ? "—"
                : `${formatTitleIdentifier(gameplay.topSkill)} (${formatInt(gameplay.topSkillLevel)})`}
            </strong>
          </div>
        </div>

        <div className="kpi-card">
          <div className="kpi-label">
            <span>Quests Completed</span>
            <Trophy size={16} aria-hidden="true" />
          </div>
          <div className="kpi-value">{formatInt(gameplay.questsCompleted)}</div>
          <div className="kpi-detail">Counted Storm quests finished</div>
        </div>
      </section>

      <div className="panel">
        <div className="panel-header">
          <h2>Skills</h2>
          <span className="panel-subtitle">
            Power Level {formatInt(gameplay.powerLevel)} across{" "}
            {formatCount(skillEntries.length, "skill")}
          </span>
        </div>
        <div className="skills-grid">
          {skillEntries.map((entry) => (
            <div key={entry.skill} className="skill-tile">
              <span>{formatTitleIdentifier(entry.skill)}</span>
              <span className="pill pill-purple">
                Lv {formatInt(entry.level)}
              </span>
            </div>
          ))}
        </div>
      </div>

      <div className="grid-3">
        <div className="panel">
          <div className="panel-header">
            <h2>Search and Destroy</h2>
            <Swords size={16} aria-hidden="true" />
          </div>
          <div className="share-list">
            <div className="share-row-head">
              <span>Matches Played</span>
              <strong>{formatInt(gameplay.rwfMatches)}</strong>
            </div>
            <div className="share-row-head">
              <span>Wins / Losses</span>
              <span>
                <strong className="pill pill-regular">
                  {formatInt(gameplay.rwfWins)}W
                </strong>{" "}
                /{" "}
                <span className="pill pill-inactive">
                  {formatInt(gameplay.rwfLosses)}L
                </span>
              </span>
            </div>
            <div className="share-row-head">
              <span>Kills / Deaths</span>
              <span className="mono">
                {formatInt(gameplay.rwfKills)} / {formatInt(gameplay.rwfDeaths)}{" "}
                ({formatKdr(gameplay.rwfKills, gameplay.rwfDeaths)} K/D)
              </span>
            </div>
            <div className="share-row-head">
              <span>Credits</span>
              <span className="pill pill-gold">
                {formatCredits(gameplay.rwfCredits)}
              </span>
            </div>
          </div>
        </div>

        <div className="panel">
          <div className="panel-header">
            <h2>Mob Arena Best Waves</h2>
            <Trophy size={16} aria-hidden="true" />
          </div>
          {arenaEntries.length === 0 ? (
            <p className="panel-subtitle">No Mob Arena waves recorded yet.</p>
          ) : (
            <div className="share-list">
              {arenaEntries.map(([arena, wave]) => (
                <div key={arena} className="share-row-head">
                  <span>{formatArenaLabel(arena)}</span>
                  <span className="pill pill-active">
                    Wave {formatInt(wave)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="panel">
          <div className="panel-header">
            <h2>Tracks &amp; Perks</h2>
          </div>
          <div className="share-list">
            {trackEntries.map(({ track, level }) => (
              <div key={track} className="share-row-head">
                <span>{formatTitleIdentifier(track)}</span>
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
        </div>
      </div>
    </div>
  );
}

export function PlayerCombatPanel({
  combat,
}: {
  readonly combat: PlayerCombatSummary;
}) {
  return (
    <div className="stack-lg">
      <section aria-label="Player combat summary" className="kpi-grid">
        <div className="kpi-card">
          <div className="kpi-label">
            <span>Survival PvP K/D</span>
            <Swords size={16} aria-hidden="true" />
          </div>
          <div className="kpi-value">{formatDecimal(combat.kdr, 2)}</div>
          <div className="kpi-detail">
            <strong>{formatInt(combat.pvpKills)}</strong> kills /{" "}
            <strong>{formatInt(combat.pvpDeaths)}</strong> deaths
          </div>
        </div>

        <div className="kpi-card">
          <div className="kpi-label">
            <span>Mobs Defeated</span>
            <Trophy size={16} aria-hidden="true" />
          </div>
          <div className="kpi-value">{formatInt(combat.mobKills)}</div>
          <div className="kpi-detail">
            Killed by mobs: <strong>{formatInt(combat.mobDeaths)}</strong>
          </div>
        </div>

        <div className="kpi-card">
          <div className="kpi-label">
            <span>Environmental Deaths</span>
            <Skull size={16} aria-hidden="true" />
          </div>
          <div className="kpi-value">{formatInt(combat.envDeaths)}</div>
          <div className="kpi-detail">Fall, lava, void &amp; hazard deaths</div>
        </div>
      </section>

      <ShareBreakdownPanel
        title="Favorite Weapons"
        subtitle="Share of player combat kills"
        items={combat.favoriteWeapons.map((weapon) => ({
          key: weapon.weapon,
          label: formatTitleIdentifier(weapon.weapon),
          sharePercent: weapon.sharePercent,
          detail: formatCount(weapon.kills, "kill"),
        }))}
      />

      <div className="panel">
        <div className="panel-header">
          <h2>Recent Combat Log</h2>
          <span className="panel-subtitle">
            Latest {formatInt(combat.recentCombat.length)} combat encounters
          </span>
        </div>
        <CombatFeedTable
          rows={combat.recentCombat}
          caption="Player recent combat log"
        />
      </div>
    </div>
  );
}
