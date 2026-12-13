import {
  BOARD_HEXES,
  HEX_RADIUS,
  getHexPixelCenter,
} from "#engine/data/board.ts";
import {
  createPieceFaces,
  type PieceImages,
} from "#client/board/piece-faces.ts";
import type { TerrainId } from "#engine/types/state.ts";

export type PrintedTerrain = Exclude<TerrainId, "home">;
export type PrintGlyph = PrintedTerrain | "tunnel" | "encounter";
export type BoardInk = {
  readonly surface: HTMLCanvasElement;
  readonly encounter: HTMLCanvasElement;
  readonly pieceFace: ReturnType<typeof createPieceFaces>;
};
type ImageSource = { image: HTMLImageElement; cropped: boolean };
export type PrintImages = Partial<Record<PrintGlyph, ImageSource>>;

// All offsets are in map coordinates. The symbols follow zoom, tilt and orbit with the artwork.
const centers = BOARD_HEXES.map((h) => getHexPixelCenter(h.id));
const left = Math.floor(Math.min(...centers.map((p) => p.x)) - HEX_RADIUS);
const top = Math.floor(Math.min(...centers.map((p) => p.y)) - HEX_RADIUS);
export const PRINT_BOUNDS = {
  left,
  top,
  width: Math.ceil(Math.max(...centers.map((p) => p.x)) + HEX_RADIUS - left),
  height: Math.ceil(Math.max(...centers.map((p) => p.y)) + HEX_RADIUS - top),
};
export const PRINT_GLYPHS: readonly PrintGlyph[] = [
  "farm",
  "forest",
  "mountain",
  "tundra",
  "village",
  "lake",
  "factory",
  "tunnel",
  "encounter",
];
export const LOWER_CHIP_Y = 0.59;
export const ENCOUNTER_DIAMETER = 0.45;
const PALETTE = {
  farm: "#e6a72d",
  forest: "#9b7151",
  mountain: "#99a4ad",
  tundra: "#386475",
  village: "#c75044",
  lake: "#354f6c",
  factory: "#ede6d8",
};
// Simple ink silhouettes for the procedural board and older asset packs.
const SYMBOLS = {
  farm: "M-5 -8 L3 -8 L5 -4 Q12 2 7 7 Q0 12 -8 6 Q-11 2 -5 -4 Z",
  forest: "M-8 0 L2 -7 Q7 -9 9 -4 Q11 -1 7 2 L-3 9 Q-12 10 -11 4 Z",
  mountain: "M-10 2 L-6 -5 L4 -7 L11 -2 L8 5 L-2 8 Z",
  tundra: "M-7 -6 Q0 -12 7 -6 L7 7 Q0 12 -7 7 Z",
  village:
    "M-3 -6 Q-5 -12 0 -12 Q5 -12 3 -6 L10 -3 L7 1 L4 0 L7 9 L2 10 L0 5 L-2 10 L-7 9 L-4 0 L-7 1 L-10 -3 Z",
  lake: "M-12 4 Q-4 0 1 2 L-1 -5 L1 -10 L4 -2 L8 1 L7 -3 L8 -7 L11 1 L13 3 Q5 2 1 6 Q-2 8 5 9 L-5 10 Q-14 8 -12 4 Z",
  factory: "M-11 8 V-2 L-5 1 V-4 L1 0 L3 -9 H5 L6 -1 L9 -7 H11 V8 Z",
};
function canvas(width: number, height: number) {
  const el = document.createElement("canvas");
  el.width = width;
  el.height = height;
  const ctx = el.getContext("2d");
  if (!ctx) throw new Error("Cannot paint the board");
  return { el, ctx };
}
function hexPath(radius: number) {
  const path = new Path2D();
  for (let i = 0; i < 6; i++) {
    const angle = Math.PI * (i / 3 - 0.5);
    const x = radius * Math.cos(angle),
      y = radius * Math.sin(angle);
    if (i === 0) path.moveTo(x, y);
    else path.lineTo(x, y);
  }
  path.closePath();
  return path;
}
function imageAt(
  ctx: CanvasRenderingContext2D,
  source: ImageSource,
  size: number,
) {
  const { image, cropped } = source;
  const side = cropped ? size * 1.28 : size;
  const scale = side / Math.max(image.width, image.height);
  const w = image.width * scale,
    h = image.height * scale;
  ctx.save();
  if (cropped) ctx.clip(hexPath(size * 0.5));
  ctx.drawImage(image, -w / 2, -h / 2, w, h);
  ctx.restore();
}
function terrainBadge(
  ctx: CanvasRenderingContext2D,
  t: PrintedTerrain,
  image?: ImageSource,
) {
  const size = HEX_RADIUS * 0.44;
  if (image) {
    imageAt(ctx, image, size);
    return;
  }
  ctx.save();
  ctx.scale(size / 32, size / 32);
  const hex = hexPath(15);
  ctx.fillStyle = PALETTE[t];
  ctx.fill(hex);
  ctx.strokeStyle = "#46392f";
  ctx.lineWidth = 2;
  ctx.stroke(hex);
  ctx.fillStyle = t === "lake" ? "#ece6d1" : "#292520";
  ctx.fill(new Path2D(SYMBOLS[t]));
  ctx.restore();
}
function tunnel(ctx: CanvasRenderingContext2D, image?: ImageSource) {
  const edge = hexPath(HEX_RADIUS * 0.965);
  ctx.strokeStyle = "#552b28";
  ctx.lineWidth = HEX_RADIUS * 0.095;
  ctx.stroke(edge);
  ctx.strokeStyle = "#cf5145";
  ctx.lineWidth = HEX_RADIUS * 0.062;
  ctx.stroke(edge);
  ctx.translate(0, HEX_RADIUS * 0.52);
  if (image) {
    imageAt(ctx, image, HEX_RADIUS * 0.55);
    return;
  }
  const arch = new Path2D("M-16 13 V-1 A16 16 0 0 1 16 -1 V13 Z");
  ctx.fillStyle = "#352b28";
  ctx.fill(arch);
  ctx.strokeStyle = "#bf4d46";
  ctx.lineWidth = 3;
  ctx.stroke(arch);
  ctx.fillStyle = "#bc514c";
  ctx.fill(new Path2D("M-5 12 V2 Q0 -6 5 2 V12 Z"));
}
function encounterFace(image?: ImageSource) {
  const { el, ctx } = canvas(192, 192);
  ctx.translate(96, 96);
  ctx.beginPath();
  ctx.arc(0, 0, 94, 0, Math.PI * 2);
  ctx.fillStyle = "#873b2e";
  ctx.fill();
  if (image) {
    imageAt(ctx, image, 182);
    return el;
  }
  for (const [r, color] of [
    [81, "#d1a153"],
    [73, "#344634"],
    [56, "#cdb465"],
    [48, "#364533"],
  ] as const) {
    ctx.beginPath();
    ctx.arc(0, 0, r, 0, Math.PI * 2);
    ctx.fillStyle = color;
    ctx.fill();
  }
  ctx.fillStyle = "#e6c879";
  for (let i = 0; i < 8; i++) {
    ctx.rotate(Math.PI / 4);
    ctx.fill(new Path2D("M0 -63 L9 -6 L0 13 L-9 -6 Z"));
  }
  return el;
}
export function paintBoard(
  images: PrintImages,
  pieces: PieceImages = {},
): BoardInk {
  const { el, ctx } = canvas(PRINT_BOUNDS.width * 2, PRINT_BOUNDS.height * 2);
  ctx.scale(2, 2);
  ctx.translate(-left, -top);
  for (const h of BOARD_HEXES) {
    if (h.terrain === "home") continue;
    const p = getHexPixelCenter(h.id);
    ctx.save();
    ctx.translate(p.x, p.y);
    if (h.isTunnel) {
      ctx.save();
      tunnel(ctx, images.tunnel);
      ctx.restore();
    }
    ctx.translate(0, -HEX_RADIUS * 0.67);
    terrainBadge(ctx, h.terrain, images[h.terrain]);
    ctx.restore();
  }
  return {
    surface: el,
    encounter: encounterFace(images.encounter),
    pieceFace: createPieceFaces(pieces),
  };
}
