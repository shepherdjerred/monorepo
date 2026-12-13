import { useId, useState, type ReactElement, type SyntheticEvent } from "react";
import { Loaded, LoadingBlock } from "#client/app/loaded.tsx";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { queryClient, trpc } from "#client/app/trpc.ts";
import { FACTIONS } from "#engine/data/factions.ts";
import { PLAYER_MATS } from "#engine/data/player-mats.ts";
import type { GameSummary } from "#shared/contract.ts";

type JoinGamePageProps = {
  readonly inviteCode: string;
};

function findByInviteCode(
  games: readonly GameSummary[],
  inviteCode: string,
): GameSummary | null {
  const normalized = inviteCode.trim().toUpperCase();
  return (
    games.find((g) => g.inviteCode.trim().toUpperCase() === normalized) ?? null
  );
}

export function JoinGamePage({ inviteCode }: JoinGamePageProps): ReactElement {
  const baseId = useId();
  const navigate = useNavigate();
  const [displayName, setDisplayName] = useState("Commander");
  const [selectedSeatIndex, setSelectedSeatIndex] = useState<number | null>(
    null,
  );

  const gamesQuery = useQuery(trpc.games.list.queryOptions());
  const loadedGames = Loaded.fromQuery(gamesQuery);

  const joinMutation = useMutation(
    trpc.games.join.mutationOptions({
      onSuccess: (res) => {
        void queryClient.invalidateQueries(trpc.games.list.queryFilter());
        void queryClient.invalidateQueries(
          trpc.games.getView.queryFilter({ gameId: res.gameId }),
        );
        void navigate({ to: "/game/$gameId", params: { gameId: res.gameId } });
      },
    }),
  );

  const handleJoin = (event: SyntheticEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const cleaned = displayName.trim();
    if (cleaned.length === 0) {
      return;
    }
    joinMutation.mutate({
      inviteCode,
      displayName: cleaned,
      ...(selectedSeatIndex === null ? {} : { seatIndex: selectedSeatIndex }),
    });
  };

  const errMsg =
    joinMutation.error === null ? null : joinMutation.error.message;

  return (
    <main className="lobby-shell">
      <header className="lobby-header">
        <div>
          <h1 className="lobby-title">Join Campaign</h1>
          <p className="lobby-subtitle">
            Invite Code: <code>{inviteCode}</code>
          </p>
        </div>
        <Link to="/" className="btn">
          Back to Lobby
        </Link>
      </header>

      <LoadingBlock
        value={loadedGames}
        fallback={<p>Looking up invite code...</p>}
        renderError={(errors) => (
          <div role="alert" className="error-banner">
            Could not load game list: {Loaded.messageOf(errors[0].error)}
          </div>
        )}
      >
        {(games) => {
          const match = findByInviteCode(games.games, inviteCode);
          return (
            <section className="card-panel">
              {match === null ? (
                <p style={{ color: "var(--text-secondary)" }}>
                  Game details not listed in recent summary, or invite code is
                  direct — enter your display name to join.
                </p>
              ) : (
                <div style={{ marginBottom: "1rem" }}>
                  <h2 style={{ marginTop: 0 }}>
                    {String(match.playerCount)}P Game · {match.status}
                  </h2>
                  <div className="seat-config-grid">
                    {match.seats.map((seat) => {
                      const isSelected = selectedSeatIndex === seat.seatIndex;
                      const factionLabel =
                        seat.faction === null
                          ? "TBD"
                          : FACTIONS[seat.faction].name;
                      const matLabel =
                        seat.playerMat === null
                          ? "TBD"
                          : PLAYER_MATS[seat.playerMat].name;
                      return (
                        <button
                          key={seat.seatIndex}
                          type="button"
                          disabled={seat.claimed}
                          className={`seat-config-card ${isSelected ? "is-checked" : ""}`}
                          style={{
                            textAlign: "start",
                            cursor: seat.claimed ? "not-allowed" : "pointer",
                            borderColor: isSelected
                              ? "var(--accent-brass)"
                              : undefined,
                          }}
                          onClick={() => {
                            setSelectedSeatIndex(seat.seatIndex);
                          }}
                        >
                          <div
                            style={{
                              display: "flex",
                              justifyContent: "space-between",
                              alignItems: "center",
                            }}
                          >
                            <strong>Seat {String(seat.seatIndex + 1)}</strong>
                            <span
                              className={
                                seat.claimed ? "badge" : "badge badge-success"
                              }
                            >
                              {seat.claimed ? "Claimed" : "Open"}
                            </span>
                          </div>
                          <span>{seat.displayName}</span>
                          <span
                            style={{
                              fontSize: "0.78rem",
                              color: "var(--text-secondary)",
                            }}
                          >
                            {factionLabel} / {matLabel}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              <form
                onSubmit={handleJoin}
                style={{
                  display: "flex",
                  flexDirection: "column",
                  gap: "0.85rem",
                  maxInlineSize: "420px",
                }}
              >
                <div className="field">
                  <label htmlFor={`${baseId}-display-name`}>
                    Your Display Name
                  </label>
                  <input
                    id={`${baseId}-display-name`}
                    className="input"
                    type="text"
                    maxLength={32}
                    required
                    value={displayName}
                    onChange={(e) => {
                      setDisplayName(e.target.value);
                    }}
                  />
                </div>

                {errMsg === null ? null : (
                  <div role="alert" className="error-banner">
                    {errMsg}
                  </div>
                )}

                <div style={{ display: "flex", gap: "0.6rem" }}>
                  <button
                    type="submit"
                    className="btn btn-primary"
                    disabled={joinMutation.isPending}
                  >
                    {joinMutation.isPending ? "Joining..." : "Join Seat"}
                  </button>
                </div>
              </form>
            </section>
          );
        }}
      </LoadingBlock>
    </main>
  );
}
