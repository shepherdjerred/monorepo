import { useId, useState, type ReactElement } from "react";
import { useAssets } from "#client/app/asset-context.tsx";
import { toBoardStateForMovement } from "#client/board/board-renderer.ts";
import { FACTIONS } from "#engine/data/factions.ts";
import { PLAYER_MATS } from "#engine/data/player-mats.ts";
import { STRUCTURE_BONUSES } from "#engine/data/structure-bonuses.ts";
import {
  getPlayerBuiltStructures,
  getPlayerDeployedUnits,
} from "#engine/rules/control.ts";
import {
  computeFinalScores,
  getPopularityTier,
} from "#engine/rules/scoring.ts";
import type {
  ViewerGameState,
  ViewerPlayerState,
} from "#engine/types/projection.ts";
import type { CanonicalGameState, StarCategory } from "#engine/types/state.ts";

type BoardTracksModalProps = {
  readonly open: boolean;
  readonly state: ViewerGameState;
  readonly actingSeat: number;
  readonly onClose: () => void;
};

type TriumphSlot = {
  readonly id: string;
  readonly label: string;
  readonly category: StarCategory;
  readonly minCount: number;
};

const TRIUMPH_SLOTS: readonly TriumphSlot[] = [
  {
    id: "upgrades",
    label: "All 6 Upgrades",
    category: "upgrades",
    minCount: 1,
  },
  { id: "mechs", label: "All 4 Mechs", category: "mechs", minCount: 1 },
  {
    id: "structures",
    label: "All 4 Structures",
    category: "structures",
    minCount: 1,
  },
  {
    id: "recruits",
    label: "All 4 Recruits",
    category: "recruits",
    minCount: 1,
  },
  { id: "workers", label: "All 8 Workers", category: "workers", minCount: 1 },
  { id: "objective", label: "Objective", category: "objective", minCount: 1 },
  { id: "combat_1", label: "Combat Win #1", category: "combat", minCount: 1 },
  { id: "combat_2", label: "Combat Win #2", category: "combat", minCount: 2 },
  {
    id: "popularity",
    label: "18 Popularity",
    category: "popularity",
    minCount: 1,
  },
  { id: "power", label: "16 Power", category: "power", minCount: 1 },
];

const POP_BANDS: readonly {
  readonly tierLabel: string;
  readonly payoutLabel: string;
  readonly values: readonly number[];
}[] = [
  {
    tierLabel: "Tier 1 (0–6)",
    payoutLabel: "$3 Star · $2 Hex · $1 Pair",
    values: [0, 1, 2, 3, 4, 5, 6],
  },
  {
    tierLabel: "Tier 2 (7–12)",
    payoutLabel: "$4 Star · $3 Hex · $2 Pair",
    values: [7, 8, 9, 10, 11, 12],
  },
  {
    tierLabel: "Tier 3 (13–18)",
    payoutLabel: "$5 Star · $4 Hex · $3 Pair",
    values: [13, 14, 15, 16, 17, 18],
  },
];

const POWER_VALUES = [
  0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16,
] as const;

function countStars(
  stars: readonly StarCategory[],
  category: StarCategory,
): number {
  return stars.filter((s) => s === category).length;
}

function getSlotProgress(
  boardState: CanonicalGameState,
  player: ViewerPlayerState,
  slot: TriumphSlot,
): string {
  switch (slot.category) {
    case "upgrades":
      return `${String(player.upgradesDone.length)}/6`;
    case "mechs":
      return `${String(player.unlockedMechAbilities.length)}/4`;
    case "structures":
      return `${String(getPlayerBuiltStructures(boardState, player.seatIndex).length)}/4`;
    case "recruits":
      return `${String(player.enlistedBonuses.length)}/4`;
    case "workers":
      return `${String(getPlayerDeployedUnits(boardState, player.seatIndex, "worker").length)}/8`;
    case "objective":
      return `${String(player.completedObjectiveIds.length)} done`;
    case "combat":
      return `${String(countStars(player.stars, "combat"))} won`;
    case "popularity":
      return `${String(player.popularity)}/18`;
    case "power":
      return `${String(player.power)}/16`;
  }
}

function TriumphTrackSection({
  state,
  boardState,
}: {
  readonly state: ViewerGameState;
  readonly boardState: CanonicalGameState;
}): ReactElement {
  const { mode, getAssetUrl } = useAssets();
  const starIconUrl = mode === "steam" ? getAssetUrl("icons/star") : null;

  return (
    <section className="tracks-section" aria-label="Triumph Track">
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
        }}
      >
        <h2
          style={{ margin: 0, fontSize: "1rem", color: "var(--accent-brass)" }}
        >
          Triumph Track (First to 6 Stars Triggers Game End)
        </h2>
      </div>
      <div className="triumph-grid">
        {TRIUMPH_SLOTS.map((slot) => (
          <div key={slot.id} className="triumph-slot-card">
            <strong style={{ fontSize: "0.78rem" }}>{slot.label}</strong>
            <div
              style={{
                display: "flex",
                flexDirection: "column",
                gap: "0.24rem",
              }}
            >
              {state.players.map((p) => {
                const earned =
                  countStars(p.stars, slot.category) >= slot.minCount;
                const faction = FACTIONS[p.faction];
                return (
                  <div
                    key={p.seatIndex}
                    className={`triumph-player-row ${earned ? "is-earned" : ""}`}
                  >
                    <span
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        gap: "0.28rem",
                        minInlineSize: 0,
                      }}
                    >
                      <span
                        className="faction-dot"
                        style={{ backgroundColor: faction.colorHex }}
                      />
                      <span
                        style={{
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {p.displayName}
                      </span>
                    </span>
                    {earned ? (
                      <span
                        className="badge badge-active"
                        style={{ padding: "0.06rem 0.35rem" }}
                      >
                        {starIconUrl === null ? (
                          "★"
                        ) : (
                          <img
                            src={starIconUrl}
                            alt="Star"
                            width={12}
                            height={12}
                          />
                        )}
                      </span>
                    ) : (
                      <span
                        style={{
                          fontSize: "0.68rem",
                          color: "var(--text-muted)",
                          fontFamily: "var(--font-mono)",
                        }}
                      >
                        {getSlotProgress(boardState, p, slot)}
                      </span>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

function PopularityAndPowerTracks({
  state,
}: {
  readonly state: ViewerGameState;
}): ReactElement {
  const { mode, getAssetUrl } = useAssets();
  const popIconUrl = mode === "steam" ? getAssetUrl("icons/popularity") : null;
  const powerIconUrl = mode === "steam" ? getAssetUrl("icons/power") : null;

  return (
    <div
      style={{
        display: "grid",
        gridTemplateColumns: "repeat(auto-fit, minmax(290px, 1fr))",
        gap: "0.85rem",
      }}
    >
      <section className="tracks-section" aria-label="Popularity Track">
        <div style={{ display: "flex", alignItems: "center", gap: "0.4rem" }}>
          {popIconUrl === null ? null : (
            <img src={popIconUrl} alt="" width={16} height={16} />
          )}
          <h2
            style={{
              margin: 0,
              fontSize: "0.96rem",
              color: "var(--accent-brass)",
            }}
          >
            Popularity Track (0–18)
          </h2>
        </div>
        <div
          style={{ display: "flex", flexDirection: "column", gap: "0.45rem" }}
        >
          {POP_BANDS.map((band) => (
            <div key={band.tierLabel} className="track-band">
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  fontSize: "0.72rem",
                  marginBottom: "0.25rem",
                }}
              >
                <strong style={{ color: "var(--accent-brass)" }}>
                  {band.tierLabel}
                </strong>
                <span style={{ color: "var(--text-secondary)" }}>
                  {band.payoutLabel}
                </span>
              </div>
              <div className="track-cells-row">
                {band.values.map((val) => {
                  const occupants = state.players.filter(
                    (p) => p.popularity === val,
                  );
                  return (
                    <div
                      key={val}
                      className={`track-cell ${occupants.length > 0 ? "has-marker" : ""}`}
                    >
                      <span className="track-cell-num">{String(val)}</span>
                      <div className="track-markers">
                        {occupants.map((p) => (
                          <span
                            key={p.seatIndex}
                            className="faction-dot"
                            title={`${p.displayName}: ${String(val)} Pop`}
                            style={{
                              backgroundColor: FACTIONS[p.faction].colorHex,
                            }}
                          />
                        ))}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      </section>

      <section className="tracks-section" aria-label="Power Track">
        <div style={{ display: "flex", alignItems: "center", gap: "0.4rem" }}>
          {powerIconUrl === null ? null : (
            <img src={powerIconUrl} alt="" width={16} height={16} />
          )}
          <h2
            style={{
              margin: 0,
              fontSize: "0.96rem",
              color: "var(--accent-brass)",
            }}
          >
            Power Track (0–16)
          </h2>
        </div>
        <div className="track-band">
          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              fontSize: "0.72rem",
              marginBottom: "0.25rem",
            }}
          >
            <strong style={{ color: "var(--accent-brass)" }}>
              Combat Power Reserve
            </strong>
            <span style={{ color: "var(--text-secondary)" }}>
              Max 7 spent per combat dial
            </span>
          </div>
          <div className="track-cells-row">
            {POWER_VALUES.map((val) => {
              const occupants = state.players.filter((p) => p.power === val);
              return (
                <div
                  key={val}
                  className={`track-cell ${occupants.length > 0 ? "has-marker" : ""}`}
                >
                  <span className="track-cell-num">{String(val)}</span>
                  <div className="track-markers">
                    {occupants.map((p) => (
                      <span
                        key={p.seatIndex}
                        className="faction-dot"
                        title={`${p.displayName}: ${String(val)} Power`}
                        style={{
                          backgroundColor: FACTIONS[p.faction].colorHex,
                        }}
                      />
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </section>
    </div>
  );
}

function ProjectedScoringSection({
  state,
  boardState,
}: {
  readonly state: ViewerGameState;
  readonly boardState: CanonicalGameState;
}): ReactElement {
  const { mode, getAssetUrl } = useAssets();
  const bonusDef = STRUCTURE_BONUSES[state.structureBonusId];
  const bonusIconUrl =
    mode === "steam" ? getAssetUrl("icons/structure_bonus") : null;
  const { scores } = computeFinalScores(boardState);

  return (
    <section
      className="tracks-section"
      aria-label="Structure Bonus and Projected Scores"
    >
      <div className="structure-bonus-card">
        {bonusIconUrl === null ? null : (
          <img src={bonusIconUrl} alt="" width={28} height={28} />
        )}
        <div>
          <strong style={{ color: "var(--accent-brass)", fontSize: "0.88rem" }}>
            Structure Bonus: {bonusDef.name}
          </strong>
          <div style={{ fontSize: "0.76rem", color: "var(--text-secondary)" }}>
            {bonusDef.description} (0/2/4/6/9 Coins)
          </div>
        </div>
      </div>

      <div className="data-table-wrap">
        <table className="data-table">
          <caption>Live Projected End-Game Score Breakdown</caption>
          <thead>
            <tr>
              <th scope="col">Rank</th>
              <th scope="col">Player</th>
              <th scope="col">Tier</th>
              <th scope="col">Stars</th>
              <th scope="col">Hexes</th>
              <th scope="col">Res</th>
              <th scope="col">Bonus</th>
              <th scope="col">Coins</th>
              <th scope="col">Total</th>
            </tr>
          </thead>
          <tbody>
            {scores.map((row) => {
              const p = state.players[row.seatIndex];
              const emblemUrl =
                mode === "steam"
                  ? getAssetUrl(`factions/${row.faction}`)
                  : null;
              return (
                <tr key={row.seatIndex}>
                  <th scope="row">#{String(row.rank)}</th>
                  <td>
                    <span
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        gap: "0.3rem",
                      }}
                    >
                      {emblemUrl === null ? null : (
                        <img src={emblemUrl} alt="" width={14} height={14} />
                      )}
                      <strong>
                        {p?.displayName ?? `Seat ${String(row.seatIndex + 1)}`}
                      </strong>
                    </span>
                  </td>
                  <td>T{String(getPopularityTier(row.popularity) + 1)}</td>
                  <td>
                    {String(row.stars)} (${String(row.starCoins)})
                  </td>
                  <td>
                    {String(row.territoriesCount)} ($
                    {String(row.territoryCoins)})
                  </td>
                  <td>
                    {String(row.resourcePairs)}p (${String(row.resourceCoins)})
                  </td>
                  <td>${String(row.structureBonusScore)}</td>
                  <td>${String(row.treasuryCoins - row.auctionDeduction)}</td>
                  <td>
                    <strong>${String(row.totalScore)}</strong>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function FactionMatGallery({
  state,
  initialSeat,
}: {
  readonly state: ViewerGameState;
  readonly initialSeat: number;
}): ReactElement {
  const { mode, getAssetUrl } = useAssets();
  const [selectedSeat, setSelectedSeat] = useState(initialSeat);
  const player = state.players[selectedSeat] ?? state.players[0];
  if (player === undefined) {
    return <p>No players found.</p>;
  }
  const faction = FACTIONS[player.faction];
  const mat = PLAYER_MATS[player.playerMat];
  const factionMatUrl =
    mode === "steam" ? getAssetUrl(`mats/faction_${player.faction}`) : null;
  const playerMatUrl =
    mode === "steam" ? getAssetUrl(`mats/player_${player.playerMat}`) : null;
  const factionPanelUrl =
    mode === "steam" ? getAssetUrl(`panels/faction_${player.faction}`) : null;
  const mechPanelUrl =
    mode === "steam" ? getAssetUrl(`panels/mech_${player.faction}`) : null;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "0.85rem" }}>
      <div className="pill-list">
        {state.players.map((p) => (
          <button
            key={p.seatIndex}
            type="button"
            className={`pill-toggle ${p.seatIndex === player.seatIndex ? "is-checked" : ""}`}
            onClick={() => {
              setSelectedSeat(p.seatIndex);
            }}
          >
            {p.displayName} ({FACTIONS[p.faction].name})
          </button>
        ))}
      </div>
      <div className="seat-config-card">
        <strong style={{ color: "var(--accent-brass)" }}>
          {faction.name} — {faction.factionAbilityName}
        </strong>
        <span style={{ fontSize: "0.82rem", color: "var(--text-secondary)" }}>
          {faction.factionAbilityDescription}
        </span>
        <span style={{ fontSize: "0.78rem", color: "var(--text-muted)" }}>
          Player Mat: {mat.name} (Priority {String(mat.turnOrderPriority)}) ·
          Riverwalk: {faction.riverwalkTerrains.join(" / ")}
        </span>
      </div>
      <div className="gallery-art-grid">
        {factionMatUrl === null ? null : (
          <figure className="gallery-figure">
            <img src={factionMatUrl} alt={`${faction.name} Faction Mat`} />
            <figcaption>Faction Mat — {faction.name}</figcaption>
          </figure>
        )}
        {playerMatUrl === null ? null : (
          <figure className="gallery-figure">
            <img src={playerMatUrl} alt={`${mat.name} Player Mat`} />
            <figcaption>Player Mat — {mat.name}</figcaption>
          </figure>
        )}
        {factionPanelUrl === null ? null : (
          <figure className="gallery-figure">
            <img
              src={factionPanelUrl}
              alt={`${faction.name} Faction Ability Panel`}
            />
            <figcaption>Faction Ability Artwork</figcaption>
          </figure>
        )}
        {mechPanelUrl === null ? null : (
          <figure className="gallery-figure">
            <img src={mechPanelUrl} alt={`${faction.name} Mech Panel`} />
            <figcaption>Mech Schematic Artwork</figcaption>
          </figure>
        )}
      </div>
    </div>
  );
}

export function BoardTracksModal({
  open,
  state,
  actingSeat,
  onClose,
}: BoardTracksModalProps): ReactElement | null {
  const baseId = useId();
  const [tab, setTab] = useState<"tracks" | "gallery">("tracks");

  if (!open) {
    return null;
  }

  const boardState = toBoardStateForMovement(state);

  return (
    <dialog
      className="tracks-dialog"
      aria-labelledby={`${baseId}-title`}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      ref={(el) => {
        if (el !== null && !el.open) {
          el.showModal();
        }
      }}
    >
      <div className="dialog-header">
        <div
          style={{
            display: "flex",
            flexWrap: "wrap",
            alignItems: "center",
            gap: "0.65rem",
          }}
        >
          <h1 id={`${baseId}-title`}>Triumph Board, Tracks &amp; Art</h1>
          <div
            style={{ display: "inline-flex", gap: "0.35rem" }}
            role="tablist"
          >
            <button
              type="button"
              role="tab"
              aria-selected={tab === "tracks"}
              className={`btn btn-sm ${tab === "tracks" ? "btn-primary" : ""}`}
              onClick={() => {
                setTab("tracks");
              }}
            >
              Triumph &amp; Tracks
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "gallery"}
              className={`btn btn-sm ${tab === "gallery" ? "btn-primary" : ""}`}
              onClick={() => {
                setTab("gallery");
              }}
            >
              Faction &amp; Mat Art
            </button>
          </div>
        </div>
        <button type="button" className="btn btn-sm" onClick={onClose}>
          Close
        </button>
      </div>

      <div className="dialog-body">
        {tab === "tracks" ? (
          <>
            <TriumphTrackSection state={state} boardState={boardState} />
            <PopularityAndPowerTracks state={state} />
            <ProjectedScoringSection state={state} boardState={boardState} />
          </>
        ) : (
          <FactionMatGallery state={state} initialSeat={actingSeat} />
        )}
      </div>
    </dialog>
  );
}
