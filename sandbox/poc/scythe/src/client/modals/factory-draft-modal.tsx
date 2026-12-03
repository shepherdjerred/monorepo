import { useId, useState, type ReactElement } from "react";
import { Maximize2, X } from "lucide-react";
import { useAssets } from "#client/app/asset-context.tsx";
import { getFactoryCard } from "#engine/data/factory-cards.ts";
import type { ScytheCommand } from "#engine/types/commands.ts";
import type { ViewerGameState } from "#engine/types/projection.ts";

type FactoryDraftModalProps = {
  readonly state: ViewerGameState;
  readonly actingSeat: number;
  readonly isMutating: boolean;
  readonly onClaim: (
    command: Extract<ScytheCommand, { readonly type: "CLAIM_FACTORY_CARD" }>,
  ) => void;
};

type ZoomCard = {
  readonly title: string;
  readonly subtitle: string;
  readonly artUrl: string;
};

export function FactoryDraftModal({
  state,
  actingSeat,
  isMutating,
  onClaim,
}: FactoryDraftModalProps): ReactElement | null {
  const baseId = useId();
  const { mode, getAssetUrl } = useAssets();
  const [zoomed, setZoomed] = useState<ZoomCard | null>(null);

  if (!state.turn.pendingFactoryClaim) {
    return null;
  }

  const availableIds = state.turn.availableFactoryIds;
  const activePlayer = state.players[state.turn.activeSeat];
  const canClaim =
    actingSeat === state.turn.activeSeat && availableIds !== null;
  const backUrl = mode === "steam" ? getAssetUrl("ui/factory_back") : null;

  return (
    <dialog
      className="factory-gallery-dialog"
      aria-labelledby={`${baseId}-title`}
      onCancel={(e) => {
        e.preventDefault();
        if (zoomed !== null) {
          setZoomed(null);
        }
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
          <h1 id={`${baseId}-title`}>Draft a Factory Card</h1>
        </div>
        <span className="badge badge-active">
          Pool: {String(state.factoryPoolCount)}
        </span>
      </div>
      <div className="dialog-body">
        {canClaim ? (
          <div className="factory-gallery-grid">
            {availableIds.map((cardId) => {
              const card = getFactoryCard(cardId);
              const artKey = `factory/factory_${String(cardId).padStart(2, "0")}`;
              const artUrl =
                mode === "steam" ? (getAssetUrl(artKey) ?? backUrl) : null;
              return (
                <article key={cardId} className="collectible-card">
                  <div className="collectible-art-wrap">
                    {artUrl === null ? (
                      <div className="art-placeholder-card">
                        Factory #{String(card.id)}
                      </div>
                    ) : (
                      <button
                        type="button"
                        className="collectible-art-btn"
                        title="Click to zoom artwork"
                        onClick={() => {
                          setZoomed({
                            title: `Factory Card #${String(card.id)}`,
                            subtitle: card.label,
                            artUrl,
                          });
                        }}
                      >
                        <img
                          src={artUrl}
                          alt={`Factory card ${String(card.id)}`}
                          className="collectible-art-img"
                        />
                        <span className="collectible-zoom-pill">
                          <Maximize2 size={12} /> Zoom
                        </span>
                      </button>
                    )}
                  </div>
                  <div className="collectible-card-footer">
                    <strong style={{ color: "var(--accent-brass)" }}>
                      Factory #{String(card.id)}
                    </strong>
                    <span
                      style={{
                        fontSize: "0.82rem",
                        color: "var(--text-primary)",
                      }}
                    >
                      Top: {card.label}
                    </span>
                    <span
                      style={{
                        fontSize: "0.75rem",
                        color: "var(--text-secondary)",
                      }}
                    >
                      Bottom: Move 1 unit up to 2 hexes
                    </span>
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      disabled={isMutating}
                      onClick={() => {
                        onClaim({
                          type: "CLAIM_FACTORY_CARD",
                          seatIndex: actingSeat,
                          factoryCardId: cardId,
                        });
                      }}
                    >
                      Claim Card #{String(card.id)}
                    </button>
                  </div>
                </article>
              );
            })}
          </div>
        ) : (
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
                alt="Factory deck"
                className="steam-card-art"
              />
            )}
            <p style={{ margin: 0, color: "var(--text-secondary)" }}>
              {activePlayer?.displayName ?? "Active player"} is inspecting the
              Factory deck...
            </p>
          </div>
        )}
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
