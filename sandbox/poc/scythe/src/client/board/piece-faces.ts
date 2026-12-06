import { FACTIONS } from "#engine/data/factions.ts";
import type { ResourceType } from "#engine/types/effects.ts";
import type {
  FactionId,
  StructureKind,
  UnitKind,
} from "#engine/types/state.ts";

export type PieceKind = ResourceType | StructureKind | UnitKind;

// One-color stamp outlines for a game without the optional original art.
const STAMPS: Record<PieceKind, string> = {
  worker:
    "M-3 -5 A4 4 0 1 1 3 -5 L10 -1 8 3 4 1 7 9 2 10 0 5 -2 10 -7 9 -4 1 -8 3 -10 -1 Z",
  character:
    "M-3 -5 A4 4 0 1 1 3 -5 L6 -2 9 8 3 7 2 11 -2 11 -4 7 -10 8 -6 -2 Z",
  mech: "M-7 -8 H7 V4 H4 V10 H1 V5 H-1 V10 H-5 V4 H-7 Z M-11 -5 H-8 V3 H-11 Z M8 -5 H11 V3 H8 Z",
  mill: "M-2 0 L-3 10 H5 L3 0 Z M0 -2 L-8 -5 -6 -9 0 -3 3 -11 7 -9 2 -2 10 0 8 5 2 0 -1 8 -5 6 Z",
  monument: "M0 -12 L4 -6 5 6 8 7 8 10 -8 10 -8 7 -5 6 -4 -6 Z",
  armory:
    "M-10 9 V-4 H-8 V-8 H-5 V-4 H-3 V-8 H0 V-4 H3 V-8 H6 V-4 H9 V9 H3 V3 H-1 V9 Z",
  mine: "M-11 9 V-1 A11 11 0 0 1 11 -1 V9 H5 V0 A5 5 0 0 0 -5 0 V9 Z",
  food: "M-5 -8 H4 L2 -4 Q11 2 7 7 Q0 12 -8 6 Q-11 2 -3 -4 Z",
  wood: "M-9 0 L2 -8 Q7 -10 10 -4 Q12 0 8 3 L-3 10 Q-11 11 -12 4 Z",
  metal: "M-11 3 L-7 -5 4 -8 11 -2 8 5 -2 8 Z",
  oil: "M-8 -6 Q0 -12 8 -6 V7 Q0 12 -8 7 Z",
};
export const PIECE_KINDS = [
  "character",
  "mech",
  "worker",
  "armory",
  "monument",
  "mine",
  "mill",
  "wood",
  "metal",
  "food",
  "oil",
] as const satisfies readonly PieceKind[];
export type PieceImages = Partial<Record<PieceKind, HTMLImageElement>>;
const RESOURCE_INK: Partial<Record<PieceKind, string>> = {
  oil: "#578498",
  wood: "#b98e68",
  food: "#dda341",
  metal: "#9fadb5",
};

export function createPieceFaces(images: PieceImages) {
  const faces = new Map<string, HTMLCanvasElement>();
  return (kind: PieceKind, faction?: FactionId, count = 1) => {
    const key = [kind, faction, count].join("/");
    const hit = faces.get(key);
    if (hit) return hit;
    const el = document.createElement("canvas");
    el.width = el.height = 128;
    const ctx = el.getContext("2d");
    if (!ctx) throw new Error("Cannot paint a board chip");
    const disk = (x: number, y: number, radius: number, color: string) => {
      ctx.beginPath();
      ctx.arc(x, y, radius, 0, Math.PI * 2);
      ctx.fillStyle = color;
      ctx.fill();
    };
    const pigment =
      faction === "polania" || faction === "crimea" ? "#2e2a23" : "#fff1dc";
    const art = images[kind];
    if (art) {
      const scale = 90 / Math.max(art.width, art.height);
      const w = art.width * scale,
        h = art.height * scale;
      ctx.drawImage(art, 64 - w / 2, 62 - h / 2, w, h);
      if (kind === "mech" || kind === "character" || kind === "worker") {
        ctx.globalCompositeOperation = "source-in";
        ctx.fillStyle = pigment;
        ctx.fillRect(0, 0, 128, 128);
      }
    } else {
      ctx.save();
      ctx.translate(64, 62);
      ctx.scale(3.8, 3.8);
      ctx.fillStyle = RESOURCE_INK[kind] ?? pigment;
      ctx.fill(new Path2D(STAMPS[kind]));
      ctx.restore();
    }
    ctx.globalCompositeOperation = "destination-over";
    disk(
      64,
      61,
      54.5,
      faction === undefined ? "#37332a" : FACTIONS[faction].colorHex,
    );
    disk(64, 61, 58, kind === "character" ? "#d2a75a" : "#c3b392");
    disk(64, 64, 61, "#423a2d");
    ctx.globalCompositeOperation = "source-over";
    if (count > 1) {
      disk(99, 97, 27, "#c4ad82");
      disk(99, 97, 24, "#2e281e");
      ctx.font = "bold 34px system-ui, sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillStyle = "#fff7db";
      ctx.fillText(String(count), 99, 98);
    }
    faces.set(key, el);
    return el;
  };
}
