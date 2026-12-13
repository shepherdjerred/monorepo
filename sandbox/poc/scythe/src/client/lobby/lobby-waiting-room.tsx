import { useState, type ReactElement } from "react";
import { Link } from "@tanstack/react-router";
import { FACTIONS } from "#engine/data/factions.ts";
import { PLAYER_MATS } from "#engine/data/player-mats.ts";
import type { GameSummary } from "#shared/contract.ts";

export function LobbyWaitingRoom({
  summary,
}: {
  readonly summary: GameSummary;
}): ReactElement {
  const [copiedInvite, setCopiedInvite] = useState(false);
  const inviteUrl = `${globalThis.location.origin}/join/${summary.inviteCode}`;
  return (
    <main className="lobby-shell">
      <header className="lobby-header">
        <div>
          <h1 className="lobby-title">Campaign Waiting Room</h1>
          <p className="lobby-subtitle">
            Invite Code: <code>{summary.inviteCode}</code> ·{" "}
            {String(summary.playerCount)} Players
          </p>
        </div>
        <Link to="/" className="btn">
          Back to Lobby
        </Link>
      </header>
      <section className="card-panel">
        <div
          style={{
            display: "flex",
            flexWrap: "wrap",
            gap: "0.75rem",
            marginBottom: "1rem",
          }}
        >
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => {
              void navigator.clipboard.writeText(inviteUrl);
              setCopiedInvite(true);
            }}
          >
            {copiedInvite ? "Invite Link Copied" : "Copy Invite Link"}
          </button>
          <Link
            to="/join/$inviteCode"
            params={{ inviteCode: summary.inviteCode }}
            className="btn"
          >
            Open Join Page
          </Link>
        </div>
        <div className="seat-config-grid">
          {summary.seats.map((seat) => (
            <div key={seat.seatIndex} className="seat-config-card">
              <div style={{ display: "flex", justifyContent: "space-between" }}>
                <strong>Seat {String(seat.seatIndex + 1)}</strong>
                <span
                  className={seat.claimed ? "badge badge-success" : "badge"}
                >
                  {seat.claimed ? "Claimed" : "Open"}
                </span>
              </div>
              <span>{seat.displayName}</span>
              <span
                style={{ fontSize: "0.78rem", color: "var(--text-secondary)" }}
              >
                {seat.faction === null
                  ? "Random Faction"
                  : FACTIONS[seat.faction].name}{" "}
                /{" "}
                {seat.playerMat === null
                  ? "Random Mat"
                  : PLAYER_MATS[seat.playerMat].name}
              </span>
            </div>
          ))}
        </div>
      </section>
    </main>
  );
}
