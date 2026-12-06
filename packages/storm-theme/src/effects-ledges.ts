import {
  createRng,
  lerp,
  type ClickGust,
  type PointerWake,
  type ViewportBounds,
} from "./effects-model.ts";
import {
  EFFECT_SPECS,
  type AppearanceMode,
  type EffectKind,
  type LedgeStyle,
} from "./effects-specs.ts";
import type { SpriteSheet } from "./effects-sprites.ts";

export type LedgeRect = {
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly width: number;
};

export type BrushPuff = {
  x: number;
  y: number;
  vx: number;
  vy: number;
  age: number;
  maxAge: number;
  size: number;
  color: string;
  rotation: number;
  spin: number;
};

export type BrushInput = {
  readonly rect: LedgeRect;
  readonly pointer: PointerWake;
  readonly clickGusts: readonly ClickGust[];
  readonly dt: number;
  readonly puffs: BrushPuff[];
};

export type LedgeRenderInput = {
  readonly style: LedgeStyle;
  readonly mode: AppearanceMode;
  readonly bounds: ViewportBounds;
  readonly headerBottom: number;
  readonly driftHeights: readonly number[];
  readonly puffs: readonly BrushPuff[];
};

const CAP_BINS = 24;
const DRIFT_BINS = 72;
export const MAX_DRIFT_HEIGHT = 26;
const MAX_PUFFS = 120;
const CAP_INSET = 6;
const BRUSH_RADIUS = 46;
const CLICK_RING_SPEED = 380;

export function createCapBins(): Float32Array {
  const bins = new Float32Array(CAP_BINS);
  for (let i = 0; i < CAP_BINS; i++) {
    bins[i] = 0.85 + Math.sin(i * 0.9) * 0.12;
  }
  return bins;
}

export function createDriftHeights(): number[] {
  return Array.from(
    { length: DRIFT_BINS },
    (_, index) => 10 + Math.sin(index * 0.25) * 4 + Math.cos(index * 0.61) * 3,
  );
}

export function accumulateDrift(
  heights: number[],
  x: number,
  width: number,
): void {
  if (heights.length === 0 || width <= 0) return;
  const bin = Math.max(
    0,
    Math.min(heights.length - 1, Math.floor((x / width) * heights.length)),
  );
  const current = heights[bin] ?? 10;
  heights[bin] = Math.min(MAX_DRIFT_HEIGHT, current + 0.1);
}

function measureBrushForce(
  bx: number,
  by: number,
  currentHeight: number,
  input: BrushInput,
): number {
  let brushed = 0;
  const { pointer, clickGusts } = input;
  if (pointer.active && currentHeight > 0.08) {
    const dist = Math.hypot(bx - pointer.x, by - pointer.y);
    const speed = Math.hypot(pointer.vx, pointer.vy);
    if (dist < BRUSH_RADIUS && speed > 25) {
      brushed = Math.min(currentHeight, (1 - dist / BRUSH_RADIUS) * 0.55);
    }
  }
  for (const gust of clickGusts) {
    const dist = Math.hypot(bx - gust.x, by - gust.y);
    if (
      Math.abs(dist - gust.age * CLICK_RING_SPEED) < 36 &&
      currentHeight > 0.1
    ) {
      brushed = Math.max(brushed, Math.min(currentHeight, 0.35));
    }
  }
  return brushed;
}

export function stepSnowCapBrushOff(
  bins: Float32Array,
  input: BrushInput,
): void {
  const { rect, pointer, dt, puffs } = input;
  const span = rect.width - CAP_INSET * 2;
  if (span <= 0) return;
  const count = bins.length;
  const random = createRng(
    Math.round(rect.left * 31 + rect.top * 17 + puffs.length * 13),
  );

  for (let i = 0; i < count; i++) {
    const u = i / Math.max(1, count - 1);
    const bx = rect.left + CAP_INSET + span * u;
    const by = rect.top - 5;
    const target = 0.88 + Math.sin(i * 0.85) * 0.12;
    const healed = Math.min(target, (bins[i] ?? 0) + dt * 0.045);
    const brushed = measureBrushForce(bx, by, healed, input);
    bins[i] = Math.max(0.02, healed - brushed);

    if (brushed > 0.02 && puffs.length < MAX_PUFFS) {
      const puffCount = Math.min(3, Math.ceil(brushed * 5));
      for (let k = 0; k < puffCount && puffs.length < MAX_PUFFS; k++) {
        puffs.push({
          x: bx + (random() - 0.5) * 14,
          y: by - random() * 4,
          vx: pointer.vx * 0.18 + (random() - 0.5) * 75,
          vy: -35 - random() * 65,
          age: 0,
          maxAge: 0.75 + random() * 0.5,
          size: 3 + random() * 5,
          color: "#ffffff",
          rotation: 0,
          spin: 0,
        });
      }
    }
  }
}

export function stepPuffs(puffs: BrushPuff[], dt: number): void {
  const drag = Math.pow(0.25, dt);
  for (let i = puffs.length - 1; i >= 0; i--) {
    const puff = puffs[i];
    if (puff === undefined) continue;
    puff.age += dt;
    if (puff.age >= puff.maxAge) {
      puffs.splice(i, 1);
      continue;
    }
    puff.vy += 120 * dt;
    puff.vx *= drag;
    puff.x += puff.vx * dt;
    puff.y += puff.vy * dt;
    puff.rotation += puff.spin * dt;
  }
}

export function drawAtmosphericMist(
  ctx: CanvasRenderingContext2D,
  effect: EffectKind,
  bounds: ViewportBounds,
  timeSeconds: number,
): void {
  const [sideRgb, bottomRgb] = EFFECT_SPECS[effect].mistColors;
  const breath = 0.86 + 0.14 * Math.sin(timeSeconds * 0.45);
  const sideWidth = Math.min(280, bounds.width * 0.24);
  const sideAlpha = (0.19 * breath).toFixed(3);

  for (const isRight of [false, true]) {
    const x0 = isRight ? bounds.width : 0;
    const x1 = isRight ? bounds.width - sideWidth : sideWidth;
    const grad = ctx.createLinearGradient(x0, 0, x1, 0);
    grad.addColorStop(0, `rgba(${sideRgb},${sideAlpha})`);
    grad.addColorStop(1, `rgba(${sideRgb},0)`);
    ctx.fillStyle = grad;
    ctx.fillRect(Math.min(x0, x1), 0, sideWidth, bounds.height);
  }

  const bottomHeight = 150;
  const bottomAlpha = (0.22 * breath).toFixed(3);
  const bottomGrad = ctx.createLinearGradient(
    0,
    bounds.height,
    0,
    bounds.height - bottomHeight,
  );
  bottomGrad.addColorStop(0, `rgba(${bottomRgb},${bottomAlpha})`);
  bottomGrad.addColorStop(1, `rgba(${bottomRgb},0)`);
  ctx.fillStyle = bottomGrad;
  ctx.fillRect(0, bounds.height - bottomHeight, bounds.width, bottomHeight);
}

export function drawSnowCap(
  ctx: CanvasRenderingContext2D,
  rect: LedgeRect,
  bins: Float32Array,
  mode: AppearanceMode,
): void {
  const span = rect.width - CAP_INSET * 2;
  if (span <= 0) return;

  ctx.save();
  ctx.beginPath();
  ctx.moveTo(rect.left + CAP_INSET, rect.top + 1.5);
  const count = bins.length;
  for (let i = 0; i < count; i++) {
    const u = i / Math.max(1, count - 1);
    const px = rect.left + CAP_INSET + span * u;
    const arch = Math.sin(u * Math.PI);
    const height = arch * (bins[i] ?? 0) * 11.5;
    ctx.lineTo(px, rect.top - height);
  }
  ctx.lineTo(rect.right - CAP_INSET, rect.top + 1.5);
  ctx.closePath();

  ctx.shadowColor =
    mode === "light" ? "rgba(55, 92, 132, 0.34)" : "rgba(10, 22, 36, 0.45)";
  ctx.shadowBlur = 4;
  ctx.shadowOffsetY = 1;

  const grad = ctx.createLinearGradient(0, rect.top - 12, 0, rect.top + 2);
  grad.addColorStop(0, "rgba(255, 255, 255, 0.96)");
  grad.addColorStop(0.65, "rgba(236, 246, 255, 0.88)");
  grad.addColorStop(1, "rgba(205, 228, 250, 0.72)");
  ctx.fillStyle = grad;
  ctx.fill();
  ctx.restore();
}

function brushFoliageBin(
  bins: Float32Array,
  item: {
    binIndex: number;
    px: number;
    py: number;
    size: number;
    rotation: number;
    style: "leaves" | "petals";
  },
  input: BrushInput,
  localRand: () => number,
): boolean {
  const next = Math.min(1, (bins[item.binIndex] ?? 0) + input.dt * 0.08);
  bins[item.binIndex] = next;

  const hit =
    input.pointer.active &&
    next > 0.5 &&
    Math.hypot(item.px - input.pointer.x, item.py - input.pointer.y) < 42;
  if (hit) {
    bins[item.binIndex] = 0;
    if (input.puffs.length < MAX_PUFFS) {
      input.puffs.push({
        x: item.px,
        y: item.py,
        vx: input.pointer.vx * 0.2 + (localRand() - 0.5) * 60,
        vy: -45 - localRand() * 55,
        age: 0,
        maxAge: 1.1,
        size: item.size,
        color: item.style === "leaves" ? "#f08538" : "#ffd0de",
        rotation: item.rotation,
        spin: (localRand() - 0.5) * 5,
      });
    }
    return false;
  }

  return next >= 0.4;
}

export function drawPerchedFoliage(
  ctx: CanvasRenderingContext2D,
  options: {
    rect: LedgeRect;
    bins: Float32Array;
    style: "leaves" | "petals";
    sprites: SpriteSheet;
    input: BrushInput;
  },
): void {
  const { rect, bins, style, sprites, input } = options;
  if (sprites.length === 0) return;
  const count = Math.max(3, Math.min(8, Math.floor(rect.width / 110)));
  const localRand = createRng(Math.round(rect.left * 7 + rect.width * 13));

  for (let k = 0; k < count; k++) {
    const sprite = sprites[Math.floor(localRand() * sprites.length)];
    if (sprite === undefined) continue;
    const px =
      rect.left +
      18 +
      (rect.width - 36) * ((k + 0.25 + localRand() * 0.5) / count);
    const py = rect.top - 1 + localRand() * 2;
    const size =
      style === "leaves" ? lerp(12, 19, localRand()) : lerp(9, 14, localRand());
    const rotation = lerp(-0.8, 0.8, localRand());
    const binIndex = Math.min(
      bins.length - 1,
      Math.floor((k / count) * bins.length),
    );
    const visible = brushFoliageBin(
      bins,
      { binIndex, px, py, size, rotation, style },
      input,
      localRand,
    );
    if (!visible) continue;

    ctx.save();
    ctx.globalAlpha = 0.9;
    ctx.translate(px, py);
    ctx.rotate(rotation);
    ctx.scale(1, 0.65);
    ctx.drawImage(sprite, -size / 2, -size / 2, size, size);
    ctx.restore();
  }
}

export function drawBottomDriftAndPuffs(
  ctx: CanvasRenderingContext2D,
  input: LedgeRenderInput,
): void {
  const { style, bounds, driftHeights, puffs } = input;

  for (const puff of puffs) {
    const remaining = 1 - puff.age / puff.maxAge;
    if (remaining <= 0.01) continue;
    ctx.save();
    ctx.globalAlpha = remaining * 0.9;
    ctx.fillStyle = puff.color;
    ctx.translate(puff.x, puff.y);
    if (puff.rotation !== 0) ctx.rotate(puff.rotation);
    ctx.beginPath();
    ctx.arc(0, 0, puff.size * 0.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  if (style === "none" || driftHeights.length < 2) return;

  ctx.save();
  ctx.beginPath();
  ctx.moveTo(0, bounds.height);
  const cols = driftHeights.length;
  for (let i = 0; i < cols; i++) {
    ctx.lineTo(
      (bounds.width * i) / (cols - 1),
      bounds.height - (driftHeights[i] ?? 10),
    );
  }
  ctx.lineTo(bounds.width, bounds.height);
  ctx.closePath();

  const grad = ctx.createLinearGradient(
    0,
    bounds.height - 32,
    0,
    bounds.height,
  );
  if (style === "snow") {
    grad.addColorStop(0, "rgba(244, 250, 255, 0.34)");
    grad.addColorStop(1, "rgba(218, 238, 255, 0.64)");
  } else if (style === "petals") {
    grad.addColorStop(0, "rgba(255, 204, 222, 0.2)");
    grad.addColorStop(1, "rgba(248, 166, 196, 0.4)");
  } else {
    grad.addColorStop(0, "rgba(214, 116, 44, 0.2)");
    grad.addColorStop(1, "rgba(164, 68, 28, 0.42)");
  }
  ctx.fillStyle = grad;
  ctx.fill();
  ctx.restore();
}
