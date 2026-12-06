import { useId, useState } from "react";
import { createPortal } from "react-dom";
import { Swords, Flag, Coins, Star, Shield } from "lucide-react";
import { useAssets } from "#client/app/asset-context.tsx";
import { GameDialog } from "#client/modals/game-dialog.tsx";
import { CardRules, PlayingCard } from "#client/modals/playing-card.tsx";
import { getFactoryCard } from "#engine/data/factory-cards.ts";
import {
  getObjectiveCard,
  objectiveDescription,
} from "#engine/data/objectives.ts";
import { PLAYER_MATS } from "#engine/data/player-mats.ts";
import { FACTIONS } from "#engine/data/factions.ts";
import type {
  ViewerGameState,
  ViewerPlayerState,
} from "#engine/types/projection.ts";
import { MatPhysicalColumns } from "./mat-physical-columns.tsx";
import { MatPiecesProvider, useMatTools } from "./mat-pieces.tsx";
import { pawnSection } from "./public-mat.ts";
import "#client/styles/public-mats.css";

function PublicCards({
  state,
  player,
}: {
  state: ViewerGameState;
  player: ViewerPlayerState;
}) {
  const factory = player.factoryCardId;
  const { manifest } = useAssets();
  const onFactory = pawnSection(state.turn, player) === "factory";
  if (factory === null && player.completedObjectiveIds.length === 0)
    return null;
  return (
    <section className="roster-earned-cards" aria-label="Revealed cards">
      {factory !== null && (
        <PlayingCard
          deck="factory"
          cardId={factory}
          title={`Factory ${String(factory)}`}
          compact
        >
          <p>
            <CardRules text={getFactoryCard(factory).label} />
          </p>
          {onFactory && <strong>Action pawn here</strong>}
        </PlayingCard>
      )}
      {player.completedObjectiveIds.map((id) => (
        <PlayingCard
          deck="objective"
          printedRules={state.config.printedCardRules}
          cardId={id}
          title={getObjectiveCard(id).name}
          key={id}
          compact
        >
          <p>
            <CardRules
              text={objectiveDescription(
                id,
                manifest.cardText?.objectives[String(id)]?.description,
                state.config.printedCardRules,
              )}
            />
          </p>
        </PlayingCard>
      ))}
    </section>
  );
}
function RosterContents({
  state,
  initialSeat,
  onClose,
}: {
  state: ViewerGameState;
  initialSeat: number;
  onClose: () => void;
}) {
  const [seat, setSeat] = useState(initialSeat);
  const { face, setFace } = useMatTools();
  const id = useId();
  const { getAssetUrl } = useAssets();
  const player = state.players.find((p) => p.seatIndex === seat);
  if (!player) throw new Error("Missing inspected player");
  const faction = FACTIONS[player.faction];
  const mat = PLAYER_MATS[player.playerMat];
  const combatIcon = getAssetUrl("icons/combat_card", "standard");
  const stats = [
    {
      label: "Objectives in hand",
      count: player.objectiveCount,
      icon: Flag,
      art: "ui/objective_back",
    },
    {
      label: "Stars in reserve",
      count: 6 - player.stars.length,
      icon: Star,
      art: "icons/star",
    },
    { label: "Coins", count: player.coins, icon: Coins, art: "icons/coin" },
  ];
  return (
    <GameDialog
      className="public-mats-dialog"
      aria-labelledby={id}
      onDismiss={onClose}
    >
      <header className="dialog-header">
        <h1 id={id}>Player mats</h1>
        <button type="button" className="btn btn-sm" onClick={onClose}>
          Close
        </button>
      </header>
      <div className="dialog-body">
        <nav className="roster-seats" aria-label="Inspect player">
          {state.players.map((p) => {
            const f = FACTIONS[p.faction];
            const crest = getAssetUrl("factions/" + p.faction, "standard");
            return (
              <button
                type="button"
                key={p.seatIndex}
                aria-pressed={p.seatIndex === seat}
                aria-label={
                  p.displayName +
                  " · " +
                  f.name +
                  " · " +
                  String(p.combatCardCount) +
                  " combat cards"
                }
                onClick={() => {
                  setSeat(p.seatIndex);
                }}
              >
                {crest === null ? (
                  <Shield
                    className="roster-crest"
                    aria-hidden="true"
                    fill={f.colorHex}
                  />
                ) : (
                  <img className="roster-crest" src={crest} alt="" />
                )}
                <span className="roster-seat-label">
                  <strong>{f.name}</strong>
                  <span>{p.displayName}</span>
                </span>
                <span className="roster-hand-count">
                  {combatIcon === null ? (
                    <Swords aria-hidden="true" />
                  ) : (
                    <img src={combatIcon} alt="" />
                  )}
                  {p.combatCardCount}
                </span>
              </button>
            );
          })}
        </nav>
        <div className="roster-controls">
          <h2>
            {face === "faction" ? faction.name : mat.name + " player mat"}
          </h2>
          <nav aria-label="Inspect mat face">
            {(["player", "faction"] as const).map((f) => (
              <button
                type="button"
                key={f}
                aria-pressed={f === face}
                onClick={() => {
                  setFace(f);
                }}
              >
                {f === "player" ? "Player mat" : "Faction mat"}
              </button>
            ))}
          </nav>
        </div>
        <MatPhysicalColumns state={state} player={player} readOnly />
        {face === "faction" && (
          <p className="roster-ability">
            <strong>{faction.factionAbilityName}</strong>{" "}
            {faction.factionAbilityDescription}
          </p>
        )}
        <dl className="roster-counts">
          {stats.map(({ label, count, icon, art: key }) => {
            const art = getAssetUrl(key, "standard");
            const Icon = icon;
            return (
              <div key={label}>
                <dt>
                  {art === null ? (
                    <Icon aria-hidden="true" />
                  ) : (
                    <img src={art} alt="" />
                  )}
                  {label}
                </dt>
                <dd>{count}</dd>
              </div>
            );
          })}
        </dl>
        <PublicCards state={state} player={player} />
      </div>
    </GameDialog>
  );
}

export function PublicMatsDialog(props: Parameters<typeof RosterContents>[0]) {
  // The live mat can be mid-upgrade while its owner inspects an opponent.
  return createPortal(
    <MatPiecesProvider>
      <RosterContents {...props} />
    </MatPiecesProvider>,
    document.body,
  );
}
