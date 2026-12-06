import { useId } from "react";
import { useAssets } from "#client/app/asset-context.tsx";
import type { FactionId } from "#engine/types/state.ts";

// Extruded wooden pieces for tables using the procedural art set.
const profiles = {
  cube: "M6 10 20 4 33 10 33 28 19 35 6 28Z M6 10 19 17 33 10 M19 17V35",
  pawn: "M8 32Q7 29 11 27Q16 21 16 17Q11 16 14 13L16 12Q11 6 16 3Q23 -1 25 7Q26 10 22 12L25 14Q27 16 22 18Q22 23 29 28Q34 34 20 35Q12 35 8 32Z",
  recruit:
    "M4 18A15 10 0 0 1 34 18V23A15 10 0 0 1 4 23Z M4 18A15 10 0 0 0 34 18",
  worker:
    "M6 32 10 23 9 17 5 19 3 15 12 10 14 10Q10 3 17 2Q24 1 23 8L21 11 31 17 28 21 23 18 22 23 28 32 21 34 16 27 13 33Z",
  mech: "M4 29 7 21 6 14 12 13 13 7 22 7 24 12 32 12 34 15 25 17 27 24 33 29 31 32 24 31 20 23 17 24 16 32 11 32 10 25 8 33 3 33Z",
  mill: "M13 32 15 18 5 25 2 21 13 13 6 6 10 2 18 12 27 4 30 8 21 16 30 25 27 28 20 22 22 32Z",
  mine: "M4 32 4 17Q15 -2 29 13L33 19 33 32 24 32 24 21Q18 12 12 21V32Z",
  armory: "M4 31 4 14 9 14 9 7 13 7 13 14 21 14 21 6 26 6 26 14 31 14 31 31Z",
  monument:
    "M7 32 7 28 12 26 13 22 15 22 17 7 20 2 23 7 25 23 27 24 27 27 32 29 32 32Z",
  star: "M19 2 24 12 35 14 27 22 29 34 19 28 9 34 11 22 3 14 14 12Z",
};

export type MatPieceKind = keyof typeof profiles;

export function MatPiece({
  kind,
  faction,
}: {
  kind: MatPieceKind;
  faction: FactionId;
}) {
  const { getAssetUrl } = useAssets();
  const gradient = useId();
  const url = getAssetUrl(`mat_pieces/${faction}/${kind}`);
  if (url !== null)
    return (
      <img
        aria-hidden="true"
        alt=""
        draggable={false}
        src={url}
        className="mat-miniature"
      />
    );
  const path = profiles[kind];
  return (
    <svg aria-hidden="true" viewBox="0 0 40 40" className="mat-miniature">
      <defs>
        <linearGradient
          id={gradient}
          x2=".8"
          y2="1"
          gradientUnits="objectBoundingBox"
        >
          <stop className="piece-lit" />
          <stop offset=".5" className="piece-painted" />
          <stop offset="1" className="piece-shaded" />
        </linearGradient>
      </defs>
      <path
        className="piece-edge"
        d={path}
        strokeLinejoin="round"
        strokeWidth="1.8"
        transform="translate(2 2)"
      />
      <path
        d={path}
        fill={`url(#${gradient})`}
        className="piece-face"
        strokeLinejoin="round"
        strokeWidth=".8"
      />
    </svg>
  );
}
