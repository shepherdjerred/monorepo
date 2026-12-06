import { useId, useState, type ReactElement } from "react";
import { DecisionDialog } from "./game-dialog.tsx";
import { useAssets } from "#client/app/asset-context.tsx";
import { BASE_FACTION_IDS, FACTIONS } from "#engine/data/factions.ts";
import { PLAYER_MATS } from "#engine/data/player-mats.ts";
import type { ScytheCommand } from "#engine/types/commands.ts";
import type { ViewerGameState } from "#engine/types/projection.ts";

type AuctionModalProps = {
  readonly state: ViewerGameState;
  readonly actingSeat: number;
  readonly isMutating: boolean;
  readonly onPlaceBid: (
    command: Extract<ScytheCommand, { readonly type: "PLACE_AUCTION_BID" }>,
  ) => void;
};

export function AuctionModal({
  state,
  actingSeat,
  isMutating,
  onPlaceBid,
}: AuctionModalProps): ReactElement | null {
  const baseId = useId();
  const { mode, getAssetUrl } = useAssets();
  const auction = state.auction;
  const [bidAmounts, setBidAmounts] = useState<
    Readonly<Record<number, number>>
  >({});

  if (auction === null || state.phase !== "auction") {
    return null;
  }

  const currentBidder = state.players[auction.currentBidderSeat];
  const isMyBidTurn = actingSeat === auction.currentBidderSeat;

  return (
    <DecisionDialog
      className="auction-dialog"
      aria-labelledby={`${baseId}-heading`}
      resumeLabel="Resume auction"
    >
      <section className="card-panel" aria-labelledby={`${baseId}-heading`}>
        <div
          style={{
            display: "flex",
            flexWrap: "wrap",
            justifyContent: "space-between",
            alignItems: "center",
            gap: "0.75rem",
            marginBottom: "1rem",
          }}
        >
          <div>
            <h1 id={`${baseId}-heading`} style={{ margin: 0 }}>
              Belanger Coin Auction
            </h1>
            <p
              style={{ margin: "0.25rem 0 0", color: "var(--text-secondary)" }}
            >
              Current Bidder:{" "}
              <strong>
                {currentBidder?.displayName ??
                  `Seat ${String(auction.currentBidderSeat + 1)}`}
              </strong>{" "}
              {isMyBidTurn ? "(Your turn to bid)" : "(Waiting for bidder)"}
            </p>
          </div>
          <span className="badge badge-warn">
            {String(auction.lockedSeats.length)}/{String(state.players.length)}{" "}
            Combos Held
          </span>
        </div>

        <div className="auction-grid">
          {auction.slots.map((slot) => {
            const faction = FACTIONS[slot.faction];
            const mat = PLAYER_MATS[slot.playerMat];
            const holder =
              slot.holderSeat === null
                ? null
                : (state.players[slot.holderSeat] ?? null);
            const minBid = slot.currentBid === null ? 0 : slot.currentBid + 1;
            const currentInput = bidAmounts[slot.comboIndex] ?? minBid;
            const alreadyMine = slot.holderSeat === actingSeat;
            const emblemUrl =
              mode === "steam" ? getAssetUrl(`factions/${slot.faction}`) : null;
            const matArtUrl =
              mode === "steam"
                ? getAssetUrl(`mats/player_${slot.playerMat}`)
                : null;

            return (
              <div
                key={slot.comboIndex}
                className="auction-slot-card"
                style={{ borderTop: `4px solid ${faction.colorHex}` }}
              >
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                  }}
                >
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
                        width={18}
                        height={18}
                        style={{ borderRadius: "3px" }}
                      />
                    )}
                    <strong>{faction.name}</strong>
                  </span>
                  <span className="badge">
                    P{String(mat.turnOrderPriority)}
                  </span>
                </div>
                {matArtUrl === null ? null : (
                  <img
                    src={matArtUrl}
                    alt={`${mat.name} mat`}
                    className="steam-card-art"
                    style={{ maxHeight: "86px" }}
                  />
                )}
                <span
                  style={{
                    color: "var(--text-secondary)",
                    fontSize: "0.84rem",
                  }}
                >
                  Mat: <strong>{mat.name}</strong> · Starts $
                  {String(mat.startingCoins)}, {String(mat.startingPopularity)}{" "}
                  Pop, {String(faction.startingPower)} Pow,{" "}
                  {String(faction.startingCombatCards)} CC
                </span>
                <div style={{ fontSize: "0.84rem" }}>
                  Current Bid:{" "}
                  {slot.currentBid === null ? (
                    <span className="badge">Unclaimed (Min $0)</span>
                  ) : (
                    <span className="badge badge-active">
                      ${String(slot.currentBid)} by{" "}
                      {holder?.displayName ??
                        `Seat ${String((slot.holderSeat ?? 0) + 1)}`}
                    </span>
                  )}
                </div>

                {isMyBidTurn && !alreadyMine ? (
                  <div
                    style={{
                      display: "flex",
                      gap: "0.5rem",
                      alignItems: "center",
                      marginTop: "auto",
                    }}
                  >
                    <label
                      htmlFor={`${baseId}-bid-${String(slot.comboIndex)}`}
                      className="visually-hidden"
                    >
                      Bid amount for {faction.name} and {mat.name}
                    </label>
                    <input
                      id={`${baseId}-bid-${String(slot.comboIndex)}`}
                      className="input"
                      type="number"
                      min={minBid}
                      max={200}
                      style={{ inlineSize: "86px" }}
                      value={Math.max(minBid, currentInput)}
                      onChange={(e) => {
                        setBidAmounts((prev) => ({
                          ...prev,
                          [slot.comboIndex]: Number(e.target.value),
                        }));
                      }}
                    />
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      disabled={isMutating}
                      onClick={() => {
                        onPlaceBid({
                          type: "PLACE_AUCTION_BID",
                          seatIndex: actingSeat,
                          comboIndex: slot.comboIndex,
                          bidAmount: Math.max(minBid, currentInput),
                        });
                      }}
                    >
                      Bid ${String(Math.max(minBid, currentInput))}
                    </button>
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      </section>

      <section className="card-panel" aria-labelledby={`${baseId}-ref-heading`}>
        <h2 id={`${baseId}-ref-heading`} style={{ marginTop: 0 }}>
          Faction Reference
        </h2>
        <div className="auction-grid">
          {BASE_FACTION_IDS.map((fId) => {
            const f = FACTIONS[fId];
            const emblemUrl =
              mode === "steam" ? getAssetUrl(`factions/${fId}`) : null;
            return (
              <div
                key={fId}
                className="auction-slot-card"
                style={{ borderLeft: `4px solid ${f.colorHex}` }}
              >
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
                  <strong>{f.name}</strong>
                </span>
                <span
                  style={{
                    fontSize: "0.82rem",
                    color: "var(--text-secondary)",
                  }}
                >
                  <strong>{f.factionAbilityName}:</strong>{" "}
                  {f.factionAbilityDescription}
                </span>
                <span
                  style={{ fontSize: "0.78rem", color: "var(--text-muted)" }}
                >
                  Riverwalk: {f.riverwalkTerrains.join(" / ")} · Mechs:{" "}
                  {f.mechAbilities.join(", ")}
                </span>
              </div>
            );
          })}
        </div>
      </section>
    </DecisionDialog>
  );
}
