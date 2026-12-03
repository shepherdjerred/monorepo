import { useId, type ReactElement } from "react";
import { Link } from "@tanstack/react-router";
import { useAssets } from "#client/app/asset-context.tsx";
import { FACTIONS } from "#engine/data/factions.ts";
import { PLAYER_MATS } from "#engine/data/player-mats.ts";
import { STRUCTURE_BONUSES } from "#engine/data/structure-bonuses.ts";
import type { ViewerGameState } from "#engine/types/projection.ts";

type GameOverModalProps = {
  readonly state: ViewerGameState;
  readonly open: boolean;
  readonly onClose: () => void;
};

export function GameOverModal({
  state,
  open,
  onClose,
}: GameOverModalProps): ReactElement | null {
  const baseId = useId();
  const { mode, getAssetUrl } = useAssets();
  const scores = state.finalScores;

  if (!open || scores === null || state.phase !== "game_over") {
    return null;
  }

  const winner =
    state.winnerSeat === null
      ? null
      : (state.players[state.winnerSeat] ?? null);
  const bonusDef = STRUCTURE_BONUSES[state.structureBonusId];
  const winnerArtUrl =
    mode === "steam" && winner !== null
      ? (getAssetUrl(`mats/loading_${winner.faction}`) ??
        getAssetUrl(`combat/${winner.faction}_char`))
      : null;

  return (
    <dialog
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
        <h1 id={`${baseId}-title`}>
          Campaign Complete —{" "}
          {winner === null
            ? "Final Scoring"
            : `${winner.displayName} (${FACTIONS[winner.faction].name}) Wins!`}
        </h1>
        <button type="button" className="btn btn-sm" onClick={onClose}>
          Inspect Board
        </button>
      </div>

      <div className="dialog-body">
        {winnerArtUrl === null ? null : (
          <div style={{ display: "flex", justifyContent: "center" }}>
            <img
              src={winnerArtUrl}
              alt={winner === null ? "Victory" : FACTIONS[winner.faction].name}
              className="steam-card-art-lg"
              style={{ maxHeight: "170px" }}
            />
          </div>
        )}
        <p
          style={{
            margin: 0,
            color: "var(--text-secondary)",
            fontSize: "0.86rem",
          }}
        >
          Structure Bonus Tile: <strong>{bonusDef.name}</strong> —{" "}
          {bonusDef.description}
        </p>

        <div className="data-table-wrap">
          <table className="data-table">
            <caption>Final Scythe Coin &amp; Tiebreaker Breakdown</caption>
            <thead>
              <tr>
                <th scope="col">Rank</th>
                <th scope="col">Player</th>
                <th scope="col">Pop Tier</th>
                <th scope="col">Stars</th>
                <th scope="col">Territories</th>
                <th scope="col">Res Pairs</th>
                <th scope="col">Struct Bonus</th>
                <th scope="col">Treasury</th>
                <th scope="col">Auction</th>
                <th scope="col">Total</th>
              </tr>
            </thead>
            <tbody>
              {scores.map((row) => {
                const p = state.players[row.seatIndex];
                const f = FACTIONS[row.faction];
                const m = PLAYER_MATS[row.playerMat];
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
                          gap: "0.35rem",
                        }}
                      >
                        {emblemUrl === null ? null : (
                          <img
                            src={emblemUrl}
                            alt=""
                            width={16}
                            height={16}
                            style={{ borderRadius: "2px" }}
                          />
                        )}
                        <strong>
                          {p?.displayName ??
                            `Seat ${String(row.seatIndex + 1)}`}
                        </strong>
                      </span>
                      <div
                        style={{
                          fontSize: "0.74rem",
                          color: "var(--text-secondary)",
                        }}
                      >
                        {f.name} / {m.name}
                      </div>
                    </td>
                    <td>
                      T{String(row.popularityTier)} ({String(row.popularity)})
                    </td>
                    <td>
                      {String(row.stars)} → ${String(row.starCoins)}
                    </td>
                    <td>
                      {String(row.territoriesCount)} → $
                      {String(row.territoryCoins)}
                    </td>
                    <td>
                      {String(row.resourcePairs)} → ${String(row.resourceCoins)}
                    </td>
                    <td>${String(row.structureBonusScore)}</td>
                    <td>${String(row.treasuryCoins)}</td>
                    <td>-${String(row.auctionDeduction)}</td>
                    <td>
                      <strong>${String(row.totalScore)}</strong>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      <div className="dialog-footer">
        <Link to="/" className="btn">
          Return to Lobby
        </Link>
        <button type="button" className="btn btn-primary" onClick={onClose}>
          Close
        </button>
      </div>
    </dialog>
  );
}
