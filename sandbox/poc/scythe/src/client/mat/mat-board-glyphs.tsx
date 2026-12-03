import type { ReactElement, ReactNode } from "react";
import { useId } from "react";
import { useAssets } from "#client/app/asset-context.tsx";
import { PLAYER_MATS } from "#engine/data/player-mats.ts";
import type { ViewerPlayerState } from "#engine/types/projection.ts";
import type { StructureKind } from "#engine/types/state.ts";

type PawnTokenProps = {
  readonly colorHex: string;
  readonly factionName: string;
};

/** Sculpted wooden faction Action Pawn placed directly on the chosen column. */
export function ActionPawnToken({
  colorHex,
  factionName,
}: PawnTokenProps): ReactNode {
  const gradId = useId();

  return (
    <span
      aria-label={`${factionName} action pawn`}
      className="phys-action-pawn"
    >
      <svg aria-hidden="true" className="phys-pawn-svg" viewBox="0 0 32 42">
        <defs>
          <radialGradient cx="35%" cy="28%" id={gradId} r="65%">
            <stop offset="0%" stopColor="rgba(255,255,255,0.55)" />
            <stop offset="55%" stopColor="rgba(255,255,255,0.08)" />
            <stop offset="100%" stopColor="rgba(0,0,0,0.35)" />
          </radialGradient>
        </defs>
        <ellipse cx="16" cy="38.5" fill="rgba(0,0,0,0.45)" rx="11" ry="3" />
        <path
          d="M7 36 C7 31, 10 27, 12.5 22 L11.5 17 C11.5 15, 13 13.5, 14 13 A5.2 5.2 0 1 1 18 13 C19 13.5, 20.5 15, 20.5 17 L19.5 22 C22 27, 25 31, 25 36 Z"
          fill={colorHex}
          stroke="#15120e"
          strokeWidth="1.6"
        />
        <path
          d="M7 36 C7 31, 10 27, 12.5 22 L11.5 17 C11.5 15, 13 13.5, 14 13 A5.2 5.2 0 1 1 18 13 C19 13.5, 20.5 15, 20.5 17 L19.5 22 C22 27, 25 31, 25 36 Z"
          fill={`url(#${gradId})`}
        />
        <ellipse
          cx="16"
          cy="14.5"
          fill="none"
          rx="4.2"
          ry="1.2"
          stroke="rgba(255,255,255,0.38)"
          strokeWidth="0.9"
        />
      </svg>
    </span>
  );
}

/** Twin miniature worker silhouettes shown inside Bolster / Produce slots. */
export function RecruitSilhouettesGlyph(): ReactNode {
  return (
    <svg aria-hidden="true" className="phys-glyph-svg" viewBox="0 0 28 20">
      <circle cx="9.5" cy="5.5" fill="currentColor" r="2.7" />
      <path
        d="M4.5 17 C4.5 12, 6.5 9.5, 9.5 9.5 C12.5 9.5, 14.5 12, 14.5 17 Z"
        fill="currentColor"
      />
      <circle cx="18.5" cy="5.5" fill="currentColor" r="2.7" />
      <path
        d="M13.5 17 C13.5 12, 15.5 9.5, 18.5 9.5 C21.5 9.5, 23.5 12, 23.5 17 Z"
        fill="currentColor"
      />
    </svg>
  );
}

/** Stone-arch Mine tunnel glyph for Deploy / Mine recess. */
export function MineTunnelGlyph(): ReactNode {
  return (
    <svg aria-hidden="true" className="phys-glyph-svg" viewBox="0 0 28 22">
      <path
        d="M4 19 L4 11 A10 10 0 0 1 24 11 L24 19 Z"
        fill="rgba(25,20,14,0.65)"
        stroke="currentColor"
        strokeWidth="1.6"
      />
      <path
        d="M9.5 19 L9.5 12 A4.5 4.5 0 0 1 18.5 12 L18.5 19 Z"
        fill="rgba(12,10,8,0.9)"
      />
    </svg>
  );
}

/** Crisp hexagon territory outline shown in the Produce top-row zone. */
export function ProduceHexGlyph({
  hasMillBonus = false,
}: {
  readonly hasMillBonus?: boolean;
}): ReactNode {
  return (
    <svg
      aria-hidden="true"
      className={`phys-produce-hex${hasMillBonus ? " is-mill-hex" : ""}`}
      viewBox="0 0 24 26"
    >
      <polygon
        fill={
          hasMillBonus ? "rgba(118, 134, 72, 0.34)" : "rgba(244, 236, 212, 0.2)"
        }
        points="12,1.5 22,7 22,19 12,24.5 2,19 2,7"
        stroke="rgba(22, 18, 12, 0.72)"
        strokeDasharray={hasMillBonus ? undefined : "2.4 1.6"}
        strokeWidth="1.5"
      />
    </svg>
  );
}

/** Cylindrical wooden Recruit token displayed inside Enlist medallions. */
export function EnlistCylinderGlyph({
  enlisted,
  colorHex,
}: {
  readonly enlisted: boolean;
  readonly colorHex: string;
}): ReactNode {
  return (
    <svg aria-hidden="true" className="phys-cylinder-svg" viewBox="0 0 20 22">
      <ellipse
        cx="10"
        cy="17"
        fill={enlisted ? colorHex : "rgba(250, 244, 228, 0.92)"}
        rx="7.5"
        ry="3.2"
        stroke="#1b1610"
        strokeWidth="1.3"
      />
      <path
        d="M2.5 7 L2.5 17 A7.5 3.2 0 0 0 17.5 17 L17.5 7 Z"
        fill={enlisted ? colorHex : "rgba(250, 244, 228, 0.92)"}
        stroke="#1b1610"
        strokeWidth="1.3"
      />
      <ellipse
        cx="10"
        cy="7"
        fill={enlisted ? colorHex : "rgba(255, 250, 238, 0.98)"}
        rx="7.5"
        ry="3.2"
        stroke="#1b1610"
        strokeWidth="1.3"
      />
    </svg>
  );
}

/** Asset-backed micro icon with graceful text fallback. */
export function MatIcon({
  iconKey,
  fallback,
  size = 13,
}: {
  readonly iconKey: string;
  readonly fallback: string;
  readonly size?: number;
}): ReactElement {
  const { mode, getAssetUrl } = useAssets();
  const url = mode === "steam" ? getAssetUrl(`icons/${iconKey}`) : null;
  return url === null ? (
    <span className="phys-icon-fallback">{fallback}</span>
  ) : (
    <img
      alt=""
      className="phys-icon-img"
      height={size}
      src={url}
      width={size}
    />
  );
}

/** Upgradeable green square with 4px upgrade pip and wooden faction cube. */
export function UpgradeSlotSquare({
  iconKey,
  fallback,
  unlocked,
  previewing,
}: {
  readonly iconKey: string;
  readonly fallback: string;
  readonly unlocked: boolean;
  readonly previewing: boolean;
}): ReactElement {
  return (
    <span
      className={`phys-slot-square is-upgradeable ${unlocked ? "is-open" : "is-covered"} ${previewing ? "is-preview-lift" : ""}`}
      title={unlocked ? "Upgraded slot unlocked" : "Covered by upgrade cube"}
    >
      <span aria-hidden="true" className="phys-upgrade-pip" />
      <MatIcon fallback={fallback} iconKey={iconKey} size={12} />
      {unlocked ? null : <span className="phys-wood-cube" />}
    </span>
  );
}

/** Printed physical structure recess at the base of a Top-Row column. */
export function StructureBonusSlot({
  kind,
  label,
  bonusText,
  built,
  extraGlyph,
}: {
  readonly kind: StructureKind;
  readonly label: string;
  readonly bonusText: string;
  readonly built: boolean;
  readonly extraGlyph?: ReactElement;
}): ReactElement {
  return (
    <div
      className={`phys-struct-slot phys-struct-${kind} ${built ? "is-built" : ""}`}
      title={`${label} (${bonusText}) — ${built ? "Built & active" : "Unbuilt"}`}
    >
      <span className="phys-struct-icon">
        <MatIcon fallback={label[0] ?? "S"} iconKey={kind} size={13} />
      </span>
      <span className="phys-struct-text">
        <strong>{label}</strong>
        <small>{bonusText}</small>
      </span>
      {extraGlyph ?? null}
    </div>
  );
}

/** Cream parchment Mat Identity Plaque tucked into the middle painting window. */
export function MatIdentityPlaque({
  player,
}: {
  readonly player: ViewerPlayerState;
}): ReactElement {
  const mat = PLAYER_MATS[player.playerMat];
  return (
    <div className="phys-mat-plaque">
      <div className="phys-plaque-title">
        <strong>{mat.name.toUpperCase()}</strong>
        <span className="phys-plaque-prio" title="Turn Order Priority">
          {String(mat.turnOrderPriority)}
        </span>
      </div>
      <div className="phys-plaque-starts">
        <span title="Starting Objectives">
          <MatIcon fallback="Obj" iconKey="objective" size={11} />{" "}
          {String(mat.startingObjectives)}
        </span>
        <span title="Starting Popularity">
          <MatIcon fallback="♥" iconKey="popularity" size={11} />{" "}
          {String(mat.startingPopularity)}
        </span>
        <span title="Starting Coins">
          <MatIcon fallback="$" iconKey="coin" size={11} />{" "}
          {String(mat.startingCoins)}
        </span>
      </div>
    </div>
  );
}
