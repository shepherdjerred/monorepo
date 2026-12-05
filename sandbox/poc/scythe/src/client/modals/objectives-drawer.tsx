import { useId, useState, type ReactElement } from "react";
import { Maximize2, X } from "lucide-react";
import { useAssets } from "#client/app/asset-context.tsx";
import { getObjectiveCard } from "#engine/data/objectives.ts";
import type { ScytheCommand } from "#engine/types/commands.ts";
import type {
  ViewerGameState,
  ViewerPlayerState,
} from "#engine/types/projection.ts";

type ObjectivesDrawerProps = {
  readonly open: boolean;
  readonly state: ViewerGameState;
  readonly player: ViewerPlayerState;
  readonly actingSeat: number;
  readonly isMutating: boolean;
  readonly onClose: () => void;
  readonly onClaim: (
    command: Extract<ScytheCommand, { readonly type: "CLAIM_OBJECTIVE" }>,
  ) => void;
};

type ZoomCard = {
  readonly title: string;
  readonly subtitle: string;
  readonly artUrl: string;
};

export function ObjectivesDrawer({
  open,
  state,
  player,
  actingSeat,
  isMutating,
  onClose,
  onClaim,
}: ObjectivesDrawerProps): ReactElement | null {
  const baseId = useId();
  const { mode, getAssetUrl } = useAssets();
  const [zoomed, setZoomed] = useState<ZoomCard | null>(null);

  if (!open) {
    return null;
  }

  const isActiveTurn =
    actingSeat === state.turn.activeSeat &&
    state.phase === "playing" &&
    state.turn.activeCombat === null &&
    state.turn.pendingCombats.length === 0 &&
    state.turn.pendingEncounter === null &&
    !state.turn.pendingFactoryClaim;

  const canStillClaimObjectiveStar =
    player.faction === "saxony" || !player.stars.includes("objective");
  const backUrl = mode === "steam" ? getAssetUrl("ui/objective_back") : null;

  return (
    <dialog
      className="gallery-dialog"
      aria-labelledby={`${baseId}-title`}
      onCancel={(e) => {
        e.preventDefault();
        if (zoomed !== null) {
          setZoomed(null);
          return;
        }
        onClose();
      }}
      ref={(el) => {
        if (el !== null && !el.open) {
          el.showModal();
        }
      }}
    >
      <div className="dialog-header">
        <div style={{ display: "flex", alignItems: "center", gap: "0.55rem" }}>
          {backUrl === null ? null : (
            <img
              src={backUrl}
              alt=""
              width={32}
              height={22}
              style={{
                borderRadius: "4px",
                objectFit: "cover",
                border: "1px solid var(--border-brass-soft)",
              }}
            />
          )}
          <h1 id={`${baseId}-title`}>
            Secret Objectives — {player.displayName}
          </h1>
        </div>
        <button
          type="button"
          className="btn btn-sm"
          onClick={() => {
            setZoomed(null);
            onClose();
          }}
        >
          Close
        </button>
      </div>

      <div className="dialog-body">
        {player.secretObjectiveIds === null ? (
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              gap: "0.75rem",
            }}
          >
            {backUrl === null ? null : (
              <img
                src={backUrl}
                alt="Hidden objective cards"
                className="steam-card-art"
              />
            )}
            <p style={{ margin: 0, color: "var(--text-secondary)" }}>
              Secret objectives are hidden for other players (
              {String(player.objectiveCount)} card(s) in hand).
            </p>
          </div>
        ) : player.secretObjectiveIds.length === 0 ? (
          <p style={{ margin: 0, color: "var(--text-secondary)" }}>
            No secret objectives remaining in hand.
          </p>
        ) : (
          <div className="objective-gallery-grid">
            {player.secretObjectiveIds.map((objId) => {
              const def = getObjectiveCard(objId);
              const progress = player.secretObjectiveProgress?.[objId];
              const satisfied = progress?.satisfied ?? false;
              const claimable =
                isActiveTurn && canStillClaimObjectiveStar && satisfied;
              const artKey = `objectives/objective_${String(objId).padStart(2, "0")}`;
              const artUrl =
                mode === "steam" ? (getAssetUrl(artKey) ?? backUrl) : null;

              return (
                <article key={objId} className="collectible-card">
                  <div className="collectible-art-wrap">
                    {artUrl === null ? (
                      <div className="art-placeholder-card">
                        Objective #{String(def.id)}
                      </div>
                    ) : (
                      <button
                        type="button"
                        className="collectible-art-btn"
                        title="Click to zoom artwork"
                        onClick={() => {
                          setZoomed({
                            title: `#${String(def.id)} ${def.name}`,
                            subtitle: def.description,
                            artUrl,
                          });
                        }}
                      >
                        <img
                          src={artUrl}
                          alt={def.name}
                          className="collectible-art-img"
                        />
                        <span className="collectible-zoom-pill">
                          <Maximize2 size={12} /> Zoom
                        </span>
                      </button>
                    )}
                    <span
                      className={`collectible-status-badge ${satisfied ? "badge badge-success" : "badge"}`}
                    >
                      {satisfied ? "Ready to Claim" : "In Progress"}
                    </span>
                  </div>
                  <div className="collectible-card-footer">
                    <strong
                      style={{
                        color: "var(--accent-brass)",
                        fontSize: "0.92rem",
                      }}
                    >
                      #{String(def.id)} {def.name}
                    </strong>
                    <span
                      style={{
                        fontSize: "0.82rem",
                        color: "var(--text-primary)",
                      }}
                    >
                      {def.description}
                    </span>
                    {progress === undefined ? null : (
                      <span
                        style={{
                          fontSize: "0.76rem",
                          color: "var(--text-secondary)",
                          fontFamily: "var(--font-mono)",
                        }}
                      >
                        Progress: {progress.summary}
                      </span>
                    )}
                    {claimable ? (
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        disabled={isMutating}
                        onClick={() => {
                          onClaim({
                            type: "CLAIM_OBJECTIVE",
                            seatIndex: player.seatIndex,
                            objectiveId: objId,
                          });
                        }}
                      >
                        Claim Objective ★
                      </button>
                    ) : null}
                  </div>
                </article>
              );
            })}
          </div>
        )}

        {player.completedObjectiveIds.length > 0 ? (
          <div>
            <h2 style={{ fontSize: "0.95rem", marginBottom: "0.4rem" }}>
              Completed Objectives
            </h2>
            <ul style={{ margin: 0, paddingInlineStart: "1.2rem" }}>
              {player.completedObjectiveIds.map((objId) => {
                const def = getObjectiveCard(objId);
                return (
                  <li key={objId}>
                    <strong>{def.name}</strong> — {def.description}
                  </li>
                );
              })}
            </ul>
          </div>
        ) : null}
      </div>

      {zoomed === null ? null : (
        <div
          className="card-lightbox-backdrop"
          onClick={() => {
            setZoomed(null);
          }}
        >
          <div
            className="card-lightbox-inner"
            onClick={(e) => {
              e.stopPropagation();
            }}
          >
            <button
              type="button"
              className="btn btn-sm card-lightbox-close"
              aria-label="Close zoom"
              onClick={() => {
                setZoomed(null);
              }}
            >
              <X size={15} /> Close
            </button>
            <img
              src={zoomed.artUrl}
              alt={zoomed.title}
              className="card-lightbox-img"
            />
            <div className="card-lightbox-caption">
              <strong>{zoomed.title}</strong>
              <span>{zoomed.subtitle}</span>
            </div>
          </div>
        </div>
      )}
    </dialog>
  );
}
