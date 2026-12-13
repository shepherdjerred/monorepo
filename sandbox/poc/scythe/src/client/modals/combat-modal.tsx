import { CombatPowerWheel } from "./combat-power-wheel.tsx";
import { DecisionDialog } from "#client/modals/game-dialog.tsx";
import { CombatCardChoice } from "./playing-card.tsx";
import { useId, useState, type ReactElement } from "react";
import { useAssets } from "#client/app/asset-context.tsx";
import { useTriggerSfx } from "#client/app/audio-engine.ts";
import { getCombatCardPower } from "#engine/data/combat-cards.ts";
import { FACTIONS } from "#engine/data/factions.ts";
import type { ScytheCommand } from "#engine/types/commands.ts";
import type {
  ViewerCombatState,
  ViewerGameState,
  ViewerPlayerState,
} from "#engine/types/projection.ts";
import { formatHexLabel } from "#shared/hex-labels.ts";

type CombatModalProps = {
  readonly state: ViewerGameState;
  readonly actingSeat: number;
  readonly isMutating: boolean;
  readonly onSwitchHotseatSeat: (seatIndex: number) => void;
  readonly onCommand: (command: ScytheCommand) => void;
};

function computeMaxCombatCards(
  state: ViewerGameState,
  combat: ViewerCombatState,
  actingSeat: number,
  actingPlayer: ViewerPlayerState | undefined,
): number {
  const unitCount =
    actingSeat === combat.attackerSeat
      ? combat.attackerUnitCount
      : combat.defenderUnitCount;
  const hasWorkerOnHex = Object.values(state.units).some(
    (u) =>
      u.ownerSeat === actingSeat &&
      u.kind === "worker" &&
      u.location === combat.hexId,
  );
  const hasPeoplesArmy =
    actingPlayer?.unlockedMechAbilities.includes("peoples_army") ?? false;
  return unitCount + (hasWorkerOnHex && hasPeoplesArmy ? 1 : 0);
}

function resolveFighterAssets(
  mode: string,
  getAssetUrl: (key: string) => string | null,
  player: ViewerPlayerState | undefined,
) {
  if (mode !== "steam" || player === undefined) {
    return { emblemUrl: null, charUrl: null, mechUrl: null };
  }
  return {
    emblemUrl: getAssetUrl(`factions/${player.faction}`),
    charUrl: getAssetUrl(`combat/${player.faction}_char`),
    mechUrl: getAssetUrl(`combat/${player.faction}_mech`),
  };
}

function FighterBannerSide({
  roleLabel,
  player,
  unitCount,
  bidStatus,
}: {
  readonly roleLabel: string;
  readonly player: ViewerPlayerState | undefined;
  readonly unitCount: number;
  readonly bidStatus: "pending" | "locked";
}): ReactElement {
  const { mode, getAssetUrl } = useAssets();
  const faction = player === undefined ? null : FACTIONS[player.faction];
  const { emblemUrl, charUrl, mechUrl } = resolveFighterAssets(
    mode,
    getAssetUrl,
    player,
  );
  const borderLeft =
    faction === null ? undefined : `4px solid ${faction.colorHex}`;

  return (
    <div className="combat-fighter-card" style={{ borderLeft }}>
      <div className="combat-fighter-portraits">
        {charUrl === null ? null : (
          <img
            src={charUrl}
            alt={`${faction?.name ?? roleLabel} character`}
            className="combat-portrait-img"
          />
        )}
        {mechUrl === null ? null : (
          <img
            src={mechUrl}
            alt={`${faction?.name ?? roleLabel} mech`}
            className="combat-portrait-img"
          />
        )}
        <div style={{ minInlineSize: 0 }}>
          <div style={{ display: "flex", alignItems: "center", gap: "0.3rem" }}>
            {emblemUrl === null ? null : (
              <img
                src={emblemUrl}
                alt=""
                width={16}
                height={16}
                style={{ borderRadius: "2px" }}
              />
            )}
            <strong style={{ fontSize: "0.9rem" }}>
              {roleLabel}: {player?.displayName ?? roleLabel}
            </strong>
          </div>
          <span style={{ fontSize: "0.78rem", color: "var(--text-secondary)" }}>
            {faction?.name ?? "Unknown"} · {String(unitCount)} Combat Unit(s)
          </span>
        </div>
      </div>
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
        }}
      >
        <span style={{ fontSize: "0.76rem", color: "var(--text-secondary)" }}>
          Power Pool: {String(player?.power ?? 0)}
        </span>
        <span
          className={
            bidStatus === "locked" ? "badge badge-success" : "badge badge-warn"
          }
        >
          Bid: {bidStatus}
        </span>
      </div>
    </div>
  );
}

function CombatDuelBanner({
  state,
  combat,
}: {
  readonly state: ViewerGameState;
  readonly combat: ViewerCombatState;
}): ReactElement {
  const { mode, getAssetUrl } = useAssets();
  const attacker = state.players[combat.attackerSeat];
  const defender = state.players[combat.defenderSeat];
  const backdropUrl =
    mode === "steam" && attacker !== undefined
      ? getAssetUrl(`mats/loading_${attacker.faction}`)
      : null;

  return (
    <div className="combat-duel-banner">
      {backdropUrl === null ? null : (
        <img src={backdropUrl} alt="" className="combat-duel-backdrop" />
      )}
      <FighterBannerSide
        roleLabel="Attacker"
        player={attacker}
        unitCount={combat.attackerUnitCount}
        bidStatus={combat.attackerBidStatus}
      />
      <div className="combat-vs-crest">VS</div>
      <FighterBannerSide
        roleLabel="Defender"
        player={defender}
        unitCount={combat.defenderUnitCount}
        bidStatus={combat.defenderBidStatus}
      />
    </div>
  );
}

function CombatBidSection({
  baseId,
  combat,
  actingSeat,
  actingPlayer,
  maxCards,
  isMutating,
  onCommand,
}: {
  readonly baseId: string;
  readonly combat: ViewerCombatState;
  readonly actingSeat: number;
  readonly actingPlayer: ViewerPlayerState | undefined;
  readonly maxCards: number;
  readonly isMutating: boolean;
  readonly onCommand: (command: ScytheCommand) => void;
}): ReactElement {
  const triggerSfx = useTriggerSfx();
  const [powerDial, setPowerDial] = useState(0);
  const [selectedCardIds, setSelectedCardIds] = useState<readonly number[]>([]);

  if (combat.myBid !== null) {
    return (
      <div className="action-composer">
        <strong>Your Sealed Bid Is Locked</strong>
        <span>
          Power Dial: {String(combat.myBid.powerDial)} · Combat Cards:{" "}
          {String(combat.myBid.combatCardIds.length)}
        </span>
        <span style={{ color: "var(--text-secondary)" }}>
          Waiting for opponent to lock their sealed bid...
        </span>
      </div>
    );
  }

  const maxDial = Math.min(7, actingPlayer?.power ?? 0);
  const clampedDial = Math.min(powerDial, maxDial);
  const hand = actingPlayer?.secretCombatCardIds ?? [];
  const cardSum = selectedCardIds.reduce(
    (sum, id) => sum + getCombatCardPower(id),
    0,
  );

  const handleSelectDial = (next: number): void => {
    const clamped = Math.max(0, Math.min(maxDial, next));
    if (clamped !== clampedDial) {
      triggerSfx("sfx_power_tick");
    }
    setPowerDial(clamped);
  };

  const toggleCard = (cardId: number): void => {
    triggerSfx("sfx_card_in");
    setSelectedCardIds((prev) =>
      prev.includes(cardId)
        ? prev.filter((id) => id !== cardId)
        : prev.length >= maxCards
          ? [...prev.slice(1), cardId]
          : [...prev, cardId],
    );
  };

  return (
    <div className="action-composer">
      <CombatPowerWheel
        baseId={baseId}
        dialValue={clampedDial}
        maxDial={maxDial}
        availablePower={actingPlayer?.power ?? 0}
        onSelectDial={handleSelectDial}
      />
      <div>
        <span style={{ fontSize: "0.84rem", color: "var(--text-secondary)" }}>
          Combat Cards (select up to {String(maxCards)}):
        </span>
        <div className="combat-hand" style={{ marginTop: "0.4rem" }}>
          {hand.length === 0 ? (
            <span style={{ color: "var(--text-muted)", fontSize: "0.82rem" }}>
              No combat cards in hand.
            </span>
          ) : (
            hand.map((cardId) => (
              <CombatCardChoice
                key={cardId}
                id={cardId}
                selected={selectedCardIds.includes(cardId)}
                disabled={isMutating || maxCards === 0}
                onChoose={() => {
                  toggleCard(cardId);
                }}
              />
            ))
          )}
        </div>
      </div>
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
        }}
      >
        <strong>Total Bid Strength: {String(clampedDial + cardSum)}</strong>
        <button
          type="button"
          className="btn btn-primary"
          disabled={isMutating}
          onClick={() => {
            triggerSfx("sfx_combat_hit");
            onCommand({
              type: "SUBMIT_COMBAT_BID",
              seatIndex: actingSeat,
              powerDial: clampedDial,
              combatCardIds: [...selectedCardIds],
            });
          }}
        >
          Lock Sealed Bid
        </button>
      </div>
    </div>
  );
}

export function CombatModal({
  state,
  actingSeat,
  isMutating,
  onSwitchHotseatSeat,
  onCommand,
}: CombatModalProps): ReactElement | null {
  const baseId = useId();
  const triggerSfx = useTriggerSfx();
  const combat = state.turn.activeCombat;

  if (combat === null) {
    return null;
  }

  const actingPlayer = state.players[actingSeat];
  const isParticipant =
    actingSeat === combat.attackerSeat || actingSeat === combat.defenderSeat;
  const maxCards = computeMaxCombatCards(
    state,
    combat,
    actingSeat,
    actingPlayer,
  );
  const canActArtillery =
    isParticipant &&
    combat.stage === "pre_combat" &&
    (actingPlayer?.unlockedMechAbilities.includes("artillery") ?? false) &&
    (actingPlayer?.power ?? 0) >= 1;

  return (
    <DecisionDialog
      aria-labelledby={`${baseId}-title`}
      resumeLabel="Resume combat"
    >
      <div className="dialog-header">
        <h1 id={`${baseId}-title`}>Combat on {formatHexLabel(combat.hexId)}</h1>
        {state.config.hotseatMode ? (
          <div style={{ display: "flex", gap: "0.35rem" }}>
            <button
              type="button"
              className={`btn btn-sm ${actingSeat === combat.attackerSeat ? "btn-primary" : ""}`}
              onClick={() => {
                onSwitchHotseatSeat(combat.attackerSeat);
              }}
            >
              Act as Attacker
            </button>
            <button
              type="button"
              className={`btn btn-sm ${actingSeat === combat.defenderSeat ? "btn-primary" : ""}`}
              onClick={() => {
                onSwitchHotseatSeat(combat.defenderSeat);
              }}
            >
              Act as Defender
            </button>
          </div>
        ) : null}
      </div>
      <div className="dialog-body">
        <CombatDuelBanner state={state} combat={combat} />
        {combat.stage === "pre_combat" ? (
          <div className="action-composer">
            <strong>Pre-Combat: Nordic Artillery</strong>
            {canActArtillery ? (
              <div style={{ display: "flex", flexWrap: "wrap", gap: "0.6rem" }}>
                <button
                  type="button"
                  className="btn btn-danger"
                  disabled={isMutating}
                  onClick={() => {
                    triggerSfx("sfx_combat_hit");
                    onCommand({
                      type: "DECIDE_ARTILLERY",
                      seatIndex: actingSeat,
                      useArtillery: true,
                    });
                  }}
                >
                  Fire Artillery (-1 Power → Opponent -2 Power)
                </button>
                <button
                  type="button"
                  className="btn"
                  disabled={isMutating}
                  onClick={() => {
                    onCommand({
                      type: "DECIDE_ARTILLERY",
                      seatIndex: actingSeat,
                      useArtillery: false,
                    });
                  }}
                >
                  Skip Artillery
                </button>
              </div>
            ) : (
              <p style={{ margin: 0, color: "var(--text-secondary)" }}>
                Waiting for Nordic Artillery decision...
              </p>
            )}
          </div>
        ) : null}
        {isParticipant && combat.stage === "sealed_bid" ? (
          <CombatBidSection
            key={actingSeat}
            baseId={baseId}
            combat={combat}
            actingSeat={actingSeat}
            actingPlayer={actingPlayer}
            maxCards={maxCards}
            isMutating={isMutating}
            onCommand={onCommand}
          />
        ) : null}
        {!isParticipant && combat.stage === "sealed_bid" ? (
          <p style={{ margin: 0, color: "var(--text-secondary)" }}>
            Spectating combat — sealed bids remain hidden until both combatants
            lock in.
          </p>
        ) : null}
      </div>
    </DecisionDialog>
  );
}
