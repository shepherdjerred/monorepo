import { useId, useState, type ReactElement, type SyntheticEvent } from "react";
import { useMutation } from "@tanstack/react-query";
import { useAssets } from "#client/app/asset-context.tsx";
import { queryClient, trpc } from "#client/app/trpc.ts";
import { BASE_FACTION_IDS, FACTIONS } from "#engine/data/factions.ts";
import { BASE_PLAYER_MAT_IDS, PLAYER_MATS } from "#engine/data/player-mats.ts";
import type {
  AiDifficulty,
  FactionId,
  PlayerMatId,
} from "#engine/types/state.ts";
import {
  AiDifficultySchema,
  FactionIdSchema,
  PlayerMatIdSchema,
  type SeatSetupInput,
} from "#shared/contract.ts";

type SeatDraft = {
  readonly displayName: string;
  readonly faction: FactionId | "random";
  readonly playerMat: PlayerMatId | "random";
  readonly aiDifficulty: AiDifficulty | null;
};

type CreateGameFormProps = {
  readonly onCreated: (gameId: string) => void;
};

const BANNED_COMBO_KEYS = new Set<string>([
  "rusviet:industrial",
  "crimea:patriotic",
]);

function makeDefaultSeats(
  count: number,
  hostName: string,
): readonly SeatDraft[] {
  return Array.from({ length: count }, (_, idx) => ({
    displayName: idx === 0 ? hostName : `Player ${String(idx + 1)}`,
    faction: "random",
    playerMat: "random",
    aiDifficulty: null,
  }));
}

function parseAiChoice(raw: string): AiDifficulty | null {
  if (raw === "human") {
    return null;
  }
  const parsed = AiDifficultySchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

function parseFactionChoice(raw: string): FactionId | "random" {
  if (raw === "random") {
    return "random";
  }
  const parsed = FactionIdSchema.safeParse(raw);
  return parsed.success ? parsed.data : "random";
}

function parseMatChoice(raw: string): PlayerMatId | "random" {
  if (raw === "random") {
    return "random";
  }
  const parsed = PlayerMatIdSchema.safeParse(raw);
  return parsed.success ? parsed.data : "random";
}

function toSeatInput(draft: SeatDraft, fallbackName: string): SeatSetupInput {
  const trimmed = draft.displayName.trim();
  return {
    displayName: trimmed.length > 0 ? trimmed : fallbackName,
    aiDifficulty: draft.aiDifficulty,
    ...(draft.faction === "random" ? {} : { faction: draft.faction }),
    ...(draft.playerMat === "random" ? {} : { playerMat: draft.playerMat }),
  };
}

function FactionRosterStrip(): ReactElement {
  const { mode, getAssetUrl } = useAssets();
  return (
    <div className="faction-showcase-strip" aria-label="Faction roster">
      {BASE_FACTION_IDS.map((fId) => {
        const f = FACTIONS[fId];
        const emblemUrl =
          mode === "steam" ? getAssetUrl(`factions/${fId}`) : null;
        const portraitUrl =
          mode === "steam"
            ? (getAssetUrl(`combat/${fId}_char`) ??
              getAssetUrl(`mats/loading_${fId}`))
            : null;
        const backdropUrl =
          mode === "steam" ? getAssetUrl(`mats/loading_${fId}`) : null;
        return (
          <div
            key={fId}
            className="faction-preview-card"
            style={{ borderTop: `3px solid ${f.colorHex}` }}
          >
            {backdropUrl === null ? null : (
              <img src={backdropUrl} alt="" className="faction-preview-bg" />
            )}
            <div
              style={{
                position: "relative",
                zIndex: 1,
                display: "flex",
                alignItems: "center",
                gap: "0.45rem",
              }}
            >
              {portraitUrl === null ? null : (
                <img
                  src={portraitUrl}
                  alt={f.name}
                  width={34}
                  height={34}
                  style={{
                    borderRadius: "6px",
                    objectFit: "cover",
                    border: "1px solid var(--border-brass-soft)",
                  }}
                />
              )}
              <div style={{ minInlineSize: 0 }}>
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: "0.28rem",
                    fontSize: "0.78rem",
                    fontWeight: 700,
                  }}
                >
                  {emblemUrl === null ? null : (
                    <img
                      src={emblemUrl}
                      alt=""
                      width={14}
                      height={14}
                      style={{ borderRadius: "2px" }}
                    />
                  )}
                  <span
                    style={{
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                    }}
                  >
                    {f.name}
                  </span>
                </div>
                <span
                  style={{ fontSize: "0.68rem", color: "var(--accent-brass)" }}
                >
                  {f.factionAbilityName}
                </span>
              </div>
            </div>
            <p
              style={{
                position: "relative",
                zIndex: 1,
                margin: 0,
                fontSize: "0.7rem",
                color: "var(--text-secondary)",
                lineHeight: 1.35,
              }}
            >
              {f.factionAbilityDescription}
            </p>
          </div>
        );
      })}
    </div>
  );
}

function SeatConfigCard({
  baseId,
  idx,
  seat,
  enableCoinAuction,
  onUpdateSeat,
}: {
  readonly baseId: string;
  readonly idx: number;
  readonly seat: SeatDraft;
  readonly enableCoinAuction: boolean;
  readonly onUpdateSeat: (idx: number, patch: Partial<SeatDraft>) => void;
}): ReactElement {
  const { mode, getAssetUrl } = useAssets();
  const factionDef = seat.faction === "random" ? null : FACTIONS[seat.faction];
  const emblemUrl =
    mode === "steam" && seat.faction !== "random"
      ? getAssetUrl(`factions/${seat.faction}`)
      : null;

  return (
    <div
      className="seat-config-card"
      style={{
        borderLeft:
          factionDef === null ? undefined : `4px solid ${factionDef.colorHex}`,
      }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "0.35rem",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: "0.35rem" }}>
          <strong style={{ fontSize: "0.82rem" }}>
            Seat {String(idx + 1)}
          </strong>
          {seat.aiDifficulty === null ? null : (
            <span
              className="ai-badge"
              title={`AI Controller (${seat.aiDifficulty})`}
            >
              AI · {seat.aiDifficulty === "easy" ? "Easy" : "Med"}
            </span>
          )}
        </div>
        {emblemUrl === null ? null : (
          <img
            src={emblemUrl}
            alt=""
            width={18}
            height={18}
            style={{ borderRadius: "3px" }}
          />
        )}
      </div>
      <div className="field">
        <label htmlFor={`${baseId}-seat-ctrl-${String(idx)}`}>Controller</label>
        <select
          id={`${baseId}-seat-ctrl-${String(idx)}`}
          className="select"
          value={seat.aiDifficulty ?? "human"}
          onChange={(e) => {
            const aiDifficulty = parseAiChoice(e.target.value);
            const isAutoName =
              seat.displayName.startsWith("Player ") ||
              seat.displayName.startsWith("Bot ");
            const nextName =
              isAutoName && idx > 0
                ? aiDifficulty === null
                  ? `Player ${String(idx + 1)}`
                  : `Bot ${String(idx + 1)}`
                : seat.displayName;
            onUpdateSeat(idx, { aiDifficulty, displayName: nextName });
          }}
        >
          <option value="human">Human Player</option>
          <option value="easy">AI (Easy)</option>
          <option value="medium">AI (Medium)</option>
        </select>
      </div>
      <div className="field">
        <label htmlFor={`${baseId}-seat-name-${String(idx)}`}>Name</label>
        <input
          id={`${baseId}-seat-name-${String(idx)}`}
          className="input"
          type="text"
          maxLength={32}
          value={seat.displayName}
          onChange={(e) => {
            onUpdateSeat(idx, { displayName: e.target.value });
          }}
        />
      </div>
      {enableCoinAuction ? null : (
        <>
          <div className="field">
            <label htmlFor={`${baseId}-seat-fac-${String(idx)}`}>Faction</label>
            <select
              id={`${baseId}-seat-fac-${String(idx)}`}
              className="select"
              value={seat.faction}
              onChange={(e) => {
                onUpdateSeat(idx, {
                  faction: parseFactionChoice(e.target.value),
                });
              }}
            >
              <option value="random">Random Faction</option>
              {BASE_FACTION_IDS.map((fId) => (
                <option key={fId} value={fId}>
                  {FACTIONS[fId].name}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor={`${baseId}-seat-mat-${String(idx)}`}>
              Player Mat
            </label>
            <select
              id={`${baseId}-seat-mat-${String(idx)}`}
              className="select"
              value={seat.playerMat}
              onChange={(e) => {
                onUpdateSeat(idx, {
                  playerMat: parseMatChoice(e.target.value),
                });
              }}
            >
              <option value="random">Random Player Mat</option>
              {BASE_PLAYER_MAT_IDS.map((mId) => (
                <option key={mId} value={mId}>
                  {PLAYER_MATS[mId].name} (P
                  {String(PLAYER_MATS[mId].turnOrderPriority)})
                </option>
              ))}
            </select>
          </div>
        </>
      )}
    </div>
  );
}

export function CreateGameForm({
  onCreated,
}: CreateGameFormProps): ReactElement {
  const baseId = useId();
  const [hostDisplayName, setHostDisplayName] = useState("Commander");
  const [playerCount, setPlayerCount] = useState<2 | 3 | 4 | 5>(2);
  const [banBrokenCombos, setBanBrokenCombos] = useState(true);
  const [enableCoinAuction, setEnableCoinAuction] = useState(false);
  const [allowSimultaneousOverlap, setAllowSimultaneousOverlap] =
    useState(true);
  const [hotseatMode, setHotseatMode] = useState(false);
  const [startImmediately, setStartImmediately] = useState(true);
  const [seats, setSeats] = useState<readonly SeatDraft[]>(() =>
    makeDefaultSeats(2, "Commander"),
  );
  const [validationError, setValidationError] = useState<string | null>(null);

  const createMutation = useMutation(
    trpc.games.create.mutationOptions({
      onSuccess: (data) => {
        void queryClient.invalidateQueries(trpc.games.list.queryFilter());
        onCreated(data.gameId);
      },
    }),
  );

  const handlePlayerCountChange = (nextCount: number): void => {
    const clamped: 2 | 3 | 4 | 5 =
      nextCount === 3 || nextCount === 4 || nextCount === 5 ? nextCount : 2;
    setPlayerCount(clamped);
    setSeats((prev) =>
      Array.from(
        { length: clamped },
        (_, idx) =>
          prev[idx] ?? {
            displayName: `Player ${String(idx + 1)}`,
            faction: "random",
            playerMat: "random",
            aiDifficulty: null,
          },
      ),
    );
  };

  const handleSoloVsAiPreset = (): void => {
    setValidationError(null);
    const trimmedHost = hostDisplayName.trim();
    const humanName = trimmedHost.length > 0 ? trimmedHost : "Commander";
    setHotseatMode(false);
    setEnableCoinAuction(false);
    setSeats((prev) =>
      Array.from({ length: playerCount }, (_, idx) => {
        const existing = prev[idx];
        return {
          displayName: idx === 0 ? humanName : `Bot ${String(idx + 1)}`,
          faction: existing?.faction ?? "random",
          playerMat: existing?.playerMat ?? "random",
          aiDifficulty: idx === 0 ? null : "medium",
        };
      }),
    );
  };

  const updateSeat = (idx: number, patch: Partial<SeatDraft>): void => {
    setSeats((prev) =>
      prev.map((item, i) => (i === idx ? { ...item, ...patch } : item)),
    );
  };

  const handleSubmit = (event: SyntheticEvent<HTMLFormElement>): void => {
    event.preventDefault();
    setValidationError(null);
    const trimmedHost = hostDisplayName.trim();
    if (trimmedHost.length === 0) {
      setValidationError("Host display name is required.");
      return;
    }
    const activeSeats = seats.slice(0, playerCount);
    if (banBrokenCombos) {
      for (const s of activeSeats) {
        if (
          s.faction !== "random" &&
          s.playerMat !== "random" &&
          BANNED_COMBO_KEYS.has(`${s.faction}:${s.playerMat}`)
        ) {
          setValidationError(
            `${FACTIONS[s.faction].name} + ${PLAYER_MATS[s.playerMat].name} is banned by house rules.`,
          );
          return;
        }
      }
    }
    createMutation.mutate({
      hostDisplayName: trimmedHost,
      config: {
        playerCount,
        banBrokenCombos,
        enableCoinAuction,
        allowSimultaneousOverlap,
        hotseatMode,
      },
      seats: activeSeats.map((s, idx) =>
        toSeatInput(s, idx === 0 ? trimmedHost : `Player ${String(idx + 1)}`),
      ),
      startImmediately,
    });
  };

  const handleLaunchDemo = (): void => {
    setValidationError(null);
    createMutation.mutate({
      hostDisplayName: "Polania Commander",
      config: {
        playerCount: 2,
        banBrokenCombos: true,
        enableCoinAuction: false,
        allowSimultaneousOverlap: true,
        hotseatMode: true,
      },
      seats: [
        {
          displayName: "Polania Commander",
          faction: "polania",
          playerMat: "mechanical",
        },
        {
          displayName: "Rusviet Vanguard",
          faction: "rusviet",
          playerMat: "patriotic",
        },
      ],
      startImmediately: true,
    });
  };

  const mutationErrMsg =
    createMutation.error === null ? null : createMutation.error.message;

  return (
    <section className="card-panel" aria-labelledby={`${baseId}-heading`}>
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "0.75rem",
          marginBottom: "0.85rem",
        }}
      >
        <h2 id={`${baseId}-heading`} style={{ margin: 0 }}>
          New Campaign
        </h2>
        <div style={{ display: "flex", flexWrap: "wrap", gap: "0.45rem" }}>
          <button
            type="button"
            className="btn btn-sm"
            disabled={createMutation.isPending}
            onClick={handleSoloVsAiPreset}
          >
            Solo vs AI
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={createMutation.isPending}
            onClick={handleLaunchDemo}
          >
            Launch 2P Hotseat Demo
          </button>
        </div>
      </div>

      <div style={{ marginBottom: "1rem" }}>
        <FactionRosterStrip />
      </div>

      <form
        onSubmit={handleSubmit}
        style={{ display: "flex", flexDirection: "column", gap: "0.85rem" }}
      >
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))",
            gap: "0.75rem",
          }}
        >
          <div className="field">
            <label htmlFor={`${baseId}-host`}>Host Display Name</label>
            <input
              id={`${baseId}-host`}
              className="input"
              type="text"
              maxLength={32}
              required
              value={hostDisplayName}
              onChange={(e) => {
                setHostDisplayName(e.target.value);
              }}
            />
          </div>
          <div className="field">
            <label htmlFor={`${baseId}-players`}>Players</label>
            <select
              id={`${baseId}-players`}
              className="select"
              value={playerCount}
              onChange={(e) => {
                handlePlayerCountChange(Number(e.target.value));
              }}
            >
              <option value={2}>2 Players</option>
              <option value={3}>3 Players</option>
              <option value={4}>4 Players</option>
              <option value={5}>5 Players</option>
            </select>
          </div>
        </div>

        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(210px, 1fr))",
            gap: "0.45rem",
          }}
        >
          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={enableCoinAuction}
              onChange={(e) => {
                setEnableCoinAuction(e.target.checked);
              }}
            />
            Belanger Coin Auction
          </label>
          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={banBrokenCombos}
              onChange={(e) => {
                setBanBrokenCombos(e.target.checked);
              }}
            />
            Ban Broken Combos
          </label>
          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={allowSimultaneousOverlap}
              onChange={(e) => {
                setAllowSimultaneousOverlap(e.target.checked);
              }}
            />
            Simultaneous Turn Overlap
          </label>
          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={hotseatMode}
              onChange={(e) => {
                setHotseatMode(e.target.checked);
              }}
            />
            Hotseat Mode (All Seats Local)
          </label>
          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={startImmediately}
              onChange={(e) => {
                setStartImmediately(e.target.checked);
              }}
            />
            Start Immediately (Skip Waiting Room)
          </label>
        </div>

        <div className="seat-config-grid">
          {seats.slice(0, playerCount).map((seat, idx) => (
            <SeatConfigCard
              key={idx}
              baseId={baseId}
              idx={idx}
              seat={seat}
              enableCoinAuction={enableCoinAuction}
              onUpdateSeat={updateSeat}
            />
          ))}
        </div>

        {validationError === null ? null : (
          <div role="alert" className="error-banner">
            {validationError}
          </div>
        )}
        {mutationErrMsg === null ? null : (
          <div role="alert" className="error-banner">
            {mutationErrMsg}
          </div>
        )}

        <div style={{ display: "flex", justifyContent: "flex-end" }}>
          <button
            type="submit"
            className="btn btn-primary"
            disabled={createMutation.isPending}
          >
            {createMutation.isPending ? "Creating..." : "Create Game"}
          </button>
        </div>
      </form>
    </section>
  );
}
