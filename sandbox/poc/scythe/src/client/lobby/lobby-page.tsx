import { useId, useState, type ReactElement, type SyntheticEvent } from "react";
import { Loaded, LoadingBlock } from "#client/app/loaded.tsx";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useAssets } from "#client/app/asset-context.tsx";
import { trpc } from "#client/app/trpc.ts";
import { CreateGameForm } from "#client/lobby/create-game-form.tsx";
import type { GameSummary } from "#shared/contract.ts";

function statusBadgeClass(status: GameSummary["status"]): string {
  switch (status) {
    case "ACTIVE":
      return "badge badge-active";
    case "AUCTION":
      return "badge badge-warn";
    case "FINISHED":
      return "badge badge-success";
    case "LOBBY":
      return "badge";
  }
}

export function LobbyPage(): ReactElement {
  const baseId = useId();
  const navigate = useNavigate();
  const { mode, getAssetUrl } = useAssets();
  const [inviteInput, setInviteInput] = useState("");
  const gamesQuery = useQuery(trpc.games.list.queryOptions());
  const loadedGames = Loaded.fromQuery(gamesQuery);

  const bgUrl = mode === "steam" ? getAssetUrl("bg/menu_02") : null;
  const logoUrl = mode === "steam" ? getAssetUrl("ui/scythe_logo") : null;

  const handleJoinSubmit = (event: SyntheticEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const cleaned = inviteInput.trim();
    if (cleaned.length === 0) {
      return;
    }
    void navigate({
      to: "/join/$inviteCode",
      params: { inviteCode: cleaned },
    });
  };

  return (
    <div className="lobby-backdrop">
      {bgUrl === null ? null : (
        <img src={bgUrl} alt="" className="lobby-backdrop-img" />
      )}
      <div className="lobby-backdrop-vignette" />
      <main className="lobby-shell">
        <header className="lobby-header">
          <div className="lobby-brand">
            {logoUrl === null ? null : (
              <img src={logoUrl} alt="Scythe" className="lobby-logo" />
            )}
            <div>
              <h1 className="lobby-title">Scythe — 1920+ Europa</h1>
              <p className="lobby-subtitle">
                Turn-based 4X strategy on the Eastern Europa hex board
              </p>
            </div>
          </div>
          <span className="badge badge-active">
            {mode === "steam"
              ? "Steam 1920+ Edition"
              : "Procedural Vector Mode"}
          </span>
        </header>

        <div className="lobby-grid">
          <CreateGameForm
            onCreated={(gameId) => {
              void navigate({ to: "/game/$gameId", params: { gameId } });
            }}
          />

          <div
            style={{ display: "flex", flexDirection: "column", gap: "1.15rem" }}
          >
            <section
              className="card-panel"
              aria-labelledby={`${baseId}-join-heading`}
            >
              <h2 id={`${baseId}-join-heading`} style={{ marginTop: 0 }}>
                Join by Invite Code
              </h2>
              <form
                onSubmit={handleJoinSubmit}
                style={{
                  display: "flex",
                  gap: "0.6rem",
                  alignItems: "flex-end",
                }}
              >
                <div className="field" style={{ flex: "1 1 auto" }}>
                  <label htmlFor={`${baseId}-invite-code`}>Invite Code</label>
                  <input
                    id={`${baseId}-invite-code`}
                    className="input"
                    type="text"
                    minLength={4}
                    maxLength={32}
                    required
                    value={inviteInput}
                    onChange={(e) => {
                      setInviteInput(e.target.value);
                    }}
                  />
                </div>
                <button type="submit" className="btn btn-primary">
                  Find Seats
                </button>
              </form>
            </section>

            <section
              className="card-panel"
              aria-labelledby={`${baseId}-games-heading`}
            >
              <h2 id={`${baseId}-games-heading`} style={{ marginTop: 0 }}>
                Recent Campaigns
              </h2>
              <LoadingBlock
                value={loadedGames}
                fallback={<p>Loading active campaigns...</p>}
                renderError={(errors) => (
                  <div role="alert" className="error-banner">
                    Failed to load games: {Loaded.messageOf(errors[0].error)}
                  </div>
                )}
              >
                {(games, meta) => (
                  <>
                    {meta.errors.length > 0 ? (
                      <div className="stale-banner">
                        Showing cached game list (refresh failed).
                      </div>
                    ) : null}
                    {games.games.length === 0 ? (
                      <p style={{ color: "var(--text-secondary)" }}>
                        No games created yet. Start a new campaign or launch the
                        2P Hotseat Demo.
                      </p>
                    ) : (
                      <ul className="game-list">
                        {games.games.map((game) => (
                          <li key={game.id} className="game-list-item">
                            <div
                              style={{
                                display: "flex",
                                flexDirection: "column",
                                gap: "0.25rem",
                              }}
                            >
                              <div
                                style={{
                                  display: "flex",
                                  flexWrap: "wrap",
                                  gap: "0.4rem",
                                  alignItems: "center",
                                }}
                              >
                                <span className={statusBadgeClass(game.status)}>
                                  {game.status}
                                </span>
                                <strong>
                                  {String(game.playerCount)}P · Round{" "}
                                  {String(game.roundNumber)}
                                </strong>
                                {game.hotseatMode ? (
                                  <span className="badge badge-overlap">
                                    Hotseat
                                  </span>
                                ) : null}
                              </div>
                              <div
                                style={{
                                  display: "flex",
                                  flexWrap: "wrap",
                                  alignItems: "center",
                                  gap: "0.35rem",
                                  fontSize: "0.8rem",
                                  color: "var(--text-secondary)",
                                }}
                              >
                                <code>{game.inviteCode}</code>
                                <span>·</span>
                                {game.seats.map((seat) => {
                                  const emblem =
                                    mode === "steam" && seat.faction !== null
                                      ? getAssetUrl(`factions/${seat.faction}`)
                                      : null;
                                  return (
                                    <span
                                      key={seat.seatIndex}
                                      style={{
                                        display: "inline-flex",
                                        alignItems: "center",
                                        gap: "0.2rem",
                                      }}
                                    >
                                      {emblem === null ? null : (
                                        <img
                                          src={emblem}
                                          alt=""
                                          width={14}
                                          height={14}
                                          style={{ borderRadius: "2px" }}
                                        />
                                      )}
                                      {seat.displayName}
                                    </span>
                                  );
                                })}
                              </div>
                            </div>
                            <div style={{ display: "flex", gap: "0.4rem" }}>
                              {game.status === "LOBBY" ? (
                                <Link
                                  to="/join/$inviteCode"
                                  params={{ inviteCode: game.inviteCode }}
                                  className="btn btn-sm"
                                >
                                  Join
                                </Link>
                              ) : null}
                              <Link
                                to="/game/$gameId"
                                params={{ gameId: game.id }}
                                className="btn btn-sm btn-primary"
                              >
                                Open
                              </Link>
                            </div>
                          </li>
                        ))}
                      </ul>
                    )}
                  </>
                )}
              </LoadingBlock>
            </section>
          </div>
        </div>
      </main>
    </div>
  );
}
