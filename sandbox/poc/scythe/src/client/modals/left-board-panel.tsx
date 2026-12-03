import { useLayoutEffect, useState, type ReactElement } from "react";
import {
  ChevronLeft,
  ChevronRight,
  Gauge,
  Heart,
  Lock,
  Shield,
  Star,
  Swords,
  Zap,
} from "lucide-react";
import { useAssets } from "#client/app/asset-context.tsx";
import { useTriggerSfx } from "#client/app/audio-engine.ts";
import {
  LEFT_PANEL_VIEWS,
  type LeftPanelView,
  uiStore,
  useUiSelector,
} from "#client/app/ui-store.ts";
import { toBoardStateForMovement } from "#client/board/board-renderer.ts";
import { getCombatCardPower } from "#engine/data/combat-cards.ts";
import { FACTIONS } from "#engine/data/factions.ts";
import {
  getPlayerBuiltStructures,
  getPlayerDeployedUnits,
} from "#engine/rules/control.ts";
import type {
  ViewerGameState,
  ViewerPlayerState,
} from "#engine/types/projection.ts";
import type {
  CanonicalGameState,
  MechAbilityId,
  StarCategory,
} from "#engine/types/state.ts";

type LeftBoardPanelProps = {
  readonly state: ViewerGameState;
  readonly actingSeat: number;
  readonly hasModalOpen: boolean;
};

const VIEW_META: Readonly<
  Record<LeftPanelView, { readonly title: string; readonly short: string }>
> = {
  faction: { title: "Faction & Mechs", short: "Faction" },
  stars: { title: "Triumph Stars", short: "Stars" },
  popularity: { title: "Popularity Track", short: "Pop" },
  power: { title: "Power Track", short: "Power" },
  combat: { title: "Combat Cards", short: "Combat" },
};

const ABILITY_META: Readonly<
  Record<MechAbilityId, { readonly name: string; readonly hint: string }>
> = {
  riverwalk: { name: "Riverwalk", hint: "Cross rivers onto faction terrains" },
  submerge: { name: "Submerge", hint: "Move to/from Lakes like tunnels" },
  camaraderie: {
    name: "Camaraderie",
    hint: "No Popularity loss when winning combat",
  },
  underpass: { name: "Underpass", hint: "Move between Mountains and Tunnels" },
  disarm: { name: "Disarm", hint: "Opponent loses 2 Power before combat" },
  wayfare: { name: "Wayfare", hint: "Move from Tunnels to any Tunnel or Home" },
  scout: { name: "Scout", hint: "Steal 1 opponent Combat Card before combat" },
  township: { name: "Township", hint: "Villages act as Tunnels for movement" },
  peoples_army: {
    name: "People's Army",
    hint: "Workers grant +1 Combat Card slot",
  },
  seawalk: { name: "Seawalk", hint: "Cross rivers onto Lakes and Forests" },
  artillery: { name: "Artillery", hint: "Pay 1 Power -> opponent -2 Power" },
  speed: { name: "Speed", hint: "Character & Mechs gain +1 movement" },
};

const TRIUMPH_CATEGORIES: readonly {
  readonly id: string;
  readonly label: string;
  readonly category: StarCategory;
  readonly minCount: number;
}[] = [
  { id: "upgrades", label: "6 Upgrades", category: "upgrades", minCount: 1 },
  { id: "mechs", label: "4 Mechs", category: "mechs", minCount: 1 },
  {
    id: "structures",
    label: "4 Structures",
    category: "structures",
    minCount: 1,
  },
  { id: "recruits", label: "4 Recruits", category: "recruits", minCount: 1 },
  { id: "workers", label: "8 Workers", category: "workers", minCount: 1 },
  { id: "objective", label: "Objective", category: "objective", minCount: 1 },
  { id: "combat_1", label: "Combat #1", category: "combat", minCount: 1 },
  { id: "combat_2", label: "Combat #2", category: "combat", minCount: 2 },
  { id: "popularity", label: "18 Pop", category: "popularity", minCount: 1 },
  { id: "power", label: "16 Power", category: "power", minCount: 1 },
];

const POP_TIERS: readonly {
  readonly label: string;
  readonly scores: string;
  readonly values: readonly number[];
}[] = [
  {
    label: "Tier 3 (13–18)",
    scores: "$5★ · $4⬡ · $3📦",
    values: [18, 17, 16, 15, 14, 13],
  },
  {
    label: "Tier 2 (7–12)",
    scores: "$4★ · $3⬡ · $2📦",
    values: [12, 11, 10, 9, 8, 7],
  },
  {
    label: "Tier 1 (0–6)",
    scores: "$3★ · $2⬡ · $1📦",
    values: [6, 5, 4, 3, 2, 1, 0],
  },
];

const POWER_VALUES = [
  16, 15, 14, 13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1, 0,
] as const;

function ViewIcon({ view }: { readonly view: LeftPanelView }): ReactElement {
  switch (view) {
    case "faction":
      return <Shield size={14} />;
    case "stars":
      return <Star size={14} />;
    case "popularity":
      return <Heart size={14} />;
    case "power":
      return <Zap size={14} />;
    case "combat":
      return <Swords size={14} />;
  }
}

function getStarProgress(
  boardState: CanonicalGameState,
  player: ViewerPlayerState,
  category: StarCategory,
): string {
  switch (category) {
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
      return `${String(player.stars.filter((s) => s === "combat").length)} won`;
    case "popularity":
      return `${String(player.popularity)}/18`;
    case "power":
      return `${String(player.power)}/16`;
  }
}

function FactionMechsView({
  state,
  actingSeat,
}: {
  readonly state: ViewerGameState;
  readonly actingSeat: number;
}): ReactElement {
  const { mode, getAssetUrl } = useAssets();
  const [inspectSeat, setInspectSeat] = useState<number | null>(null);
  const target =
    state.players[inspectSeat ?? actingSeat] ??
    state.players[actingSeat] ??
    state.players[0];
  if (target === undefined) {
    return <p style={{ margin: 0 }}>No players.</p>;
  }
  const faction = FACTIONS[target.faction];
  const heroUrl =
    mode === "steam"
      ? (getAssetUrl(`panels/faction_${target.faction}`) ??
        getAssetUrl(`mats/faction_${target.faction}`))
      : null;

  return (
    <div className="left-panel-scroll">
      <div className="pill-list">
        {state.players.map((p) => (
          <button
            key={p.seatIndex}
            type="button"
            className={`pill-toggle ${p.seatIndex === target.seatIndex ? "is-checked" : ""}`}
            onClick={() => {
              setInspectSeat(p.seatIndex);
            }}
          >
            <span
              className="faction-dot"
              style={{ backgroundColor: FACTIONS[p.faction].colorHex }}
            />
            <span>{p.displayName}</span>
            {p.aiDifficulty === null ? null : (
              <span className="ai-badge" title={`AI (${p.aiDifficulty})`}>
                AI
              </span>
            )}
          </button>
        ))}
      </div>

      {heroUrl === null ? null : (
        <img src={heroUrl} alt={faction.name} className="left-panel-hero" />
      )}

      <div className="left-panel-card">
        <strong style={{ color: "var(--accent-brass)", fontSize: "0.84rem" }}>
          {faction.name}
        </strong>
        <div style={{ fontSize: "0.74rem", color: "var(--text-secondary)" }}>
          <strong>{faction.factionAbilityName}:</strong>{" "}
          {faction.factionAbilityDescription}
        </div>
      </div>

      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
        }}
      >
        <strong style={{ fontSize: "0.76rem", color: "var(--text-secondary)" }}>
          Mech Abilities
        </strong>
        <span className="badge badge-active">
          {String(target.unlockedMechAbilities.length)}/4 Mechs Deployed
        </span>
      </div>

      <div style={{ display: "flex", flexDirection: "column", gap: "0.35rem" }}>
        {faction.mechAbilities.map((ab) => {
          const unlocked = target.unlockedMechAbilities.includes(ab);
          const meta = ABILITY_META[ab];
          const iconUrl =
            mode === "steam"
              ? getAssetUrl(`abilities/${target.faction}_${ab}`)
              : null;
          return (
            <div
              key={ab}
              className={`left-mech-row ${unlocked ? "is-unlocked" : "is-locked"}`}
            >
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: "0.35rem",
                }}
              >
                <span
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: "0.35rem",
                    fontWeight: 700,
                    fontSize: "0.76rem",
                  }}
                >
                  {iconUrl === null ? (
                    ab === "speed" ? (
                      <Gauge size={14} />
                    ) : null
                  ) : (
                    <img
                      src={iconUrl}
                      alt=""
                      width={18}
                      height={18}
                      style={{ borderRadius: "3px" }}
                    />
                  )}
                  {meta.name}
                </span>
                <span className={unlocked ? "badge badge-success" : "badge"}>
                  {unlocked ? (
                    "Deployed"
                  ) : (
                    <>
                      <Lock size={10} /> Deploy to unlock
                    </>
                  )}
                </span>
              </div>
              <span
                style={{ fontSize: "0.7rem", color: "var(--text-secondary)" }}
              >
                {meta.hint}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function StarsTriumphView({
  state,
  actingSeat,
}: {
  readonly state: ViewerGameState;
  readonly actingSeat: number;
}): ReactElement {
  const { mode, getAssetUrl } = useAssets();
  const boardState = toBoardStateForMovement(state);
  const actingPlayer = state.players[actingSeat] ?? state.players[0];
  const starUrl = mode === "steam" ? getAssetUrl("icons/star") : null;

  return (
    <div className="left-panel-scroll">
      <div className="pill-list">
        {state.players.map((p) => (
          <span
            key={p.seatIndex}
            className="badge"
            style={{ borderLeft: `3px solid ${FACTIONS[p.faction].colorHex}` }}
          >
            {p.displayName}: ★ {String(p.stars.length)}/6
          </span>
        ))}
      </div>

      <div style={{ display: "flex", flexDirection: "column", gap: "0.3rem" }}>
        {TRIUMPH_CATEGORIES.map((slot) => {
          const claimers = state.players.filter(
            (p) =>
              p.stars.filter((s) => s === slot.category).length >=
              slot.minCount,
          );
          const prog =
            actingPlayer === undefined
              ? ""
              : getStarProgress(boardState, actingPlayer, slot.category);
          return (
            <div key={slot.id} className="left-ladder-row">
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: "0.35rem",
                }}
              >
                {starUrl === null ? (
                  <span>★</span>
                ) : (
                  <img src={starUrl} alt="" width={12} height={12} />
                )}
                <strong style={{ fontSize: "0.75rem" }}>{slot.label}</strong>
              </div>
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: "0.28rem",
                }}
              >
                {claimers.map((c) => (
                  <span
                    key={c.seatIndex}
                    className="faction-dot"
                    title={`${c.displayName} claimed ${slot.label}`}
                    style={{ backgroundColor: FACTIONS[c.faction].colorHex }}
                  />
                ))}
                <span
                  style={{
                    fontSize: "0.69rem",
                    color: "var(--text-muted)",
                    fontFamily: "var(--font-mono)",
                  }}
                >
                  {prog}
                </span>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function PopularityLadderView({
  state,
}: {
  readonly state: ViewerGameState;
}): ReactElement {
  return (
    <div className="left-panel-scroll">
      {POP_TIERS.map((tier) => (
        <div key={tier.label} className="left-tier-block">
          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              fontSize: "0.69rem",
              marginBottom: "0.22rem",
            }}
          >
            <strong style={{ color: "var(--accent-brass)" }}>
              {tier.label}
            </strong>
            <span style={{ color: "var(--text-secondary)" }}>
              {tier.scores}
            </span>
          </div>
          {tier.values.map((val) => {
            const occupants = state.players.filter((p) => p.popularity === val);
            return (
              <div
                key={val}
                className={`left-rung ${occupants.length > 0 ? "has-occupant" : ""} ${val === 18 ? "is-star-rung" : ""}`}
              >
                <span className="left-rung-num">
                  {String(val)}
                  {val === 18 ? " ★" : ""}
                </span>
                <div className="track-markers">
                  {occupants.map((p) => (
                    <span
                      key={p.seatIndex}
                      className="left-player-marker"
                      style={{ borderColor: FACTIONS[p.faction].colorHex }}
                    >
                      <span
                        className="faction-dot"
                        style={{
                          backgroundColor: FACTIONS[p.faction].colorHex,
                        }}
                      />
                      {p.displayName}
                    </span>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
}

function PowerLadderView({
  state,
}: {
  readonly state: ViewerGameState;
}): ReactElement {
  return (
    <div className="left-panel-scroll">
      <div className="left-tier-block">
        {POWER_VALUES.map((val) => {
          const occupants = state.players.filter((p) => p.power === val);
          const tag = val === 16 ? " ★" : val === 7 ? " Max Dial" : "";
          return (
            <div
              key={val}
              className={`left-rung ${occupants.length > 0 ? "has-occupant" : ""} ${val === 16 ? "is-star-rung" : ""}`}
            >
              <span className="left-rung-num">
                {String(val)}
                {tag}
              </span>
              <div className="track-markers">
                {occupants.map((p) => (
                  <span
                    key={p.seatIndex}
                    className="left-player-marker"
                    style={{ borderColor: FACTIONS[p.faction].colorHex }}
                  >
                    <span
                      className="faction-dot"
                      style={{ backgroundColor: FACTIONS[p.faction].colorHex }}
                    />
                    {p.displayName}
                  </span>
                ))}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function CombatCardsView({
  state,
  actingSeat,
}: {
  readonly state: ViewerGameState;
  readonly actingSeat: number;
}): ReactElement {
  const { mode, getAssetUrl } = useAssets();
  const actingPlayer = state.players[actingSeat];
  const cardIconUrl =
    mode === "steam" ? getAssetUrl("icons/combat_card") : null;
  const myCards = actingPlayer?.secretCombatCardIds ?? null;
  const totalHandPower =
    myCards === null
      ? 0
      : myCards.reduce((sum, id) => sum + getCombatCardPower(id), 0);
  const opponents = state.players.filter((p) => p.seatIndex !== actingSeat);

  return (
    <div className="left-panel-scroll">
      <div className="left-panel-card">
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
          }}
        >
          <strong style={{ fontSize: "0.78rem", color: "var(--accent-brass)" }}>
            Your Hand ({actingPlayer?.displayName ?? "Viewer"})
          </strong>
          {myCards === null ? null : (
            <span className="badge badge-active">
              Total +{String(totalHandPower)}
            </span>
          )}
        </div>
        {myCards === null ? (
          <p
            style={{
              margin: 0,
              fontSize: "0.73rem",
              color: "var(--text-secondary)",
            }}
          >
            Spectating — combat cards are hidden.
          </p>
        ) : myCards.length === 0 ? (
          <p
            style={{
              margin: 0,
              fontSize: "0.73rem",
              color: "var(--text-muted)",
            }}
          >
            No combat cards in hand.
          </p>
        ) : (
          <div className="left-combat-grid">
            {myCards.map((cId) => {
              const pwr = getCombatCardPower(cId);
              return (
                <div key={cId} className="left-combat-card">
                  {cardIconUrl === null ? null : (
                    <img src={cardIconUrl} alt="" width={16} height={16} />
                  )}
                  <strong>+{String(pwr)}</strong>
                  <span
                    style={{ fontSize: "0.62rem", color: "var(--text-muted)" }}
                  >
                    #{String(cId)}
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <strong style={{ fontSize: "0.74rem", color: "var(--text-secondary)" }}>
        Opponents
      </strong>
      {opponents.map((opp) => {
        const emblemUrl =
          mode === "steam" ? getAssetUrl(`factions/${opp.faction}`) : null;
        const backCount = Math.min(opp.combatCardCount, 5);
        return (
          <div key={opp.seatIndex} className="left-ladder-row">
            <span
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: "0.3rem",
                fontSize: "0.74rem",
              }}
            >
              {emblemUrl === null ? null : (
                <img src={emblemUrl} alt="" width={14} height={14} />
              )}
              {opp.displayName}
            </span>
            <span
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: "0.3rem",
              }}
            >
              <span className="card-back-fan" aria-hidden="true">
                {Array.from({ length: backCount }, (_, i) => (
                  <span key={i} className="card-back-mini" />
                ))}
              </span>
              <span className="badge">{String(opp.combatCardCount)} cards</span>
            </span>
          </div>
        );
      })}

      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          fontSize: "0.72rem",
          color: "var(--text-secondary)",
          paddingTop: "0.25rem",
          borderTop: "1px solid var(--border-subtle)",
        }}
      >
        <span>
          Deck: <strong>{String(state.combatDeckRemaining)}</strong>
        </span>
        <span>
          Discard: <strong>{String(state.combatDiscardCount)}</strong>
        </span>
      </div>
    </div>
  );
}

export function LeftBoardPanel({
  state,
  actingSeat,
  hasModalOpen,
}: LeftBoardPanelProps): ReactElement {
  const triggerSfx = useTriggerSfx();
  const view = useUiSelector((s) => s.context.leftPanelView);
  const collapsed = useUiSelector((s) => s.context.leftPanelCollapsed);

  useLayoutEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (hasModalOpen || event.metaKey || event.ctrlKey || event.altKey) {
        return;
      }
      if (event.key !== "[" && event.key !== "]") {
        return;
      }
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }
      event.preventDefault();
      uiStore.trigger.cycleLeftPanelView({
        direction: event.key === "[" ? -1 : 1,
      });
    };
    globalThis.addEventListener("keydown", onKeyDown);
    return () => {
      globalThis.removeEventListener("keydown", onKeyDown);
    };
  }, [hasModalOpen]);

  if (collapsed) {
    return (
      <aside className="left-board-rail" aria-label="Board overlay navigation">
        <button
          type="button"
          className="btn btn-sm btn-ghost"
          title="Expand panel"
          aria-label="Expand left board panel"
          onClick={() => {
            triggerSfx("sfx_click_button");
            uiStore.trigger.toggleLeftPanelCollapsed();
          }}
        >
          <ChevronRight size={15} />
        </button>
        {LEFT_PANEL_VIEWS.map((v) => (
          <button
            key={v}
            type="button"
            className={`btn btn-sm ${view === v ? "btn-primary" : "btn-ghost"}`}
            title={VIEW_META[v].title}
            aria-label={VIEW_META[v].title}
            onClick={() => {
              triggerSfx("sfx_click_button");
              uiStore.trigger.setLeftPanelView({ view: v });
            }}
          >
            <ViewIcon view={v} />
          </button>
        ))}
      </aside>
    );
  }

  return (
    <aside className="left-board-panel" aria-label={VIEW_META[view].title}>
      <div className="left-panel-header">
        <div style={{ display: "flex", alignItems: "center", gap: "0.25rem" }}>
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            aria-label="Previous panel view"
            title="Previous ([)"
            onClick={() => {
              triggerSfx("sfx_click_button");
              uiStore.trigger.cycleLeftPanelView({ direction: -1 });
            }}
          >
            <ChevronLeft size={14} />
          </button>
          <strong style={{ fontSize: "0.84rem", color: "var(--accent-brass)" }}>
            {VIEW_META[view].title}
          </strong>
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            aria-label="Next panel view"
            title="Next (])"
            onClick={() => {
              triggerSfx("sfx_click_button");
              uiStore.trigger.cycleLeftPanelView({ direction: 1 });
            }}
          >
            <ChevronRight size={14} />
          </button>
        </div>
        <button
          type="button"
          className="btn btn-sm btn-ghost"
          aria-label="Collapse left board panel"
          title="Collapse panel"
          onClick={() => {
            triggerSfx("sfx_click_button");
            uiStore.trigger.toggleLeftPanelCollapsed();
          }}
        >
          <ChevronLeft size={14} />
        </button>
      </div>

      <div
        className="left-panel-tabs"
        role="tablist"
        aria-label="Board panel views"
      >
        {LEFT_PANEL_VIEWS.map((v) => (
          <button
            key={v}
            type="button"
            role="tab"
            aria-selected={view === v}
            className={`left-panel-tab ${view === v ? "is-active" : ""}`}
            title={VIEW_META[v].title}
            onClick={() => {
              triggerSfx("sfx_click_button");
              uiStore.trigger.setLeftPanelView({ view: v });
            }}
          >
            <ViewIcon view={v} />
            <span>{VIEW_META[v].short}</span>
          </button>
        ))}
      </div>

      {view === "faction" ? (
        <FactionMechsView state={state} actingSeat={actingSeat} />
      ) : null}
      {view === "stars" ? (
        <StarsTriumphView state={state} actingSeat={actingSeat} />
      ) : null}
      {view === "popularity" ? <PopularityLadderView state={state} /> : null}
      {view === "power" ? <PowerLadderView state={state} /> : null}
      {view === "combat" ? (
        <CombatCardsView state={state} actingSeat={actingSeat} />
      ) : null}
    </aside>
  );
}
