import {
  EFFECT_SPECS,
  type AppearanceMode,
  type EffectKind,
} from "./effects-specs.ts";

export type SpriteSheet = readonly HTMLCanvasElement[];

const SPRITE_SIZE = 64;

function createOffscreen(size = SPRITE_SIZE): {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
} {
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (ctx === null) {
    throw new Error("Unable to initialize Storm effects 2D sprite context");
  }
  return { canvas, ctx };
}

function drawSoftSnowPuff(
  mode: AppearanceMode,
  rimStrength: number,
  bokeh: boolean,
): HTMLCanvasElement {
  const { canvas, ctx } = createOffscreen();
  const half = SPRITE_SIZE / 2;
  const radius = bokeh ? half * 0.94 : half * 0.82;

  if (mode === "light" && rimStrength > 0) {
    const rim = ctx.createRadialGradient(
      half,
      half,
      radius * 0.35,
      half,
      half,
      radius,
    );
    rim.addColorStop(0, "rgba(68, 108, 152, 0)");
    rim.addColorStop(0.68, `rgba(68, 108, 152, ${String(rimStrength)})`);
    rim.addColorStop(1, "rgba(68, 108, 152, 0)");
    ctx.fillStyle = rim;
    ctx.beginPath();
    ctx.arc(half, half, radius, 0, Math.PI * 2);
    ctx.fill();
  }

  const grad = ctx.createRadialGradient(half, half, 0, half, half, radius);
  if (bokeh) {
    grad.addColorStop(0, "rgba(255, 255, 255, 0.96)");
    grad.addColorStop(0.42, "rgba(238, 248, 255, 0.68)");
    grad.addColorStop(0.76, "rgba(215, 238, 255, 0.24)");
    grad.addColorStop(1, "rgba(215, 238, 255, 0)");
  } else {
    grad.addColorStop(0, "rgba(255, 255, 255, 1)");
    grad.addColorStop(0.5, "rgba(244, 250, 255, 0.92)");
    grad.addColorStop(0.82, "rgba(218, 240, 255, 0.32)");
    grad.addColorStop(1, "rgba(218, 240, 255, 0)");
  }
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.arc(half, half, radius, 0, Math.PI * 2);
  ctx.fill();
  return canvas;
}

function drawSnowCrystal(
  mode: AppearanceMode,
  ornate: boolean,
): HTMLCanvasElement {
  const { canvas, ctx } = createOffscreen();
  const half = SPRITE_SIZE / 2;

  // Soft crystalline halo behind the branches.
  const halo = ctx.createRadialGradient(half, half, 1, half, half, half * 0.9);
  halo.addColorStop(
    0,
    mode === "light"
      ? "rgba(230, 244, 255, 0.45)"
      : "rgba(220, 242, 255, 0.55)",
  );
  halo.addColorStop(1, "rgba(220, 242, 255, 0)");
  ctx.fillStyle = halo;
  ctx.beginPath();
  ctx.arc(half, half, half * 0.9, 0, Math.PI * 2);
  ctx.fill();

  ctx.save();
  ctx.translate(half, half);
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  const drawBranches = (color: string, width: number) => {
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    const arm = half * 0.72;
    for (let branch = 0; branch < 6; branch++) {
      ctx.save();
      ctx.rotate((branch * Math.PI) / 3);
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(0, -arm);
      // Primary chevron barbs.
      const barb1Y = -arm * 0.52;
      const barb1Len = arm * 0.34;
      ctx.moveTo(0, barb1Y);
      ctx.lineTo(-barb1Len * 0.72, barb1Y - barb1Len * 0.72);
      ctx.moveTo(0, barb1Y);
      ctx.lineTo(barb1Len * 0.72, barb1Y - barb1Len * 0.72);

      if (ornate) {
        const barb2Y = -arm * 0.78;
        const barb2Len = arm * 0.22;
        ctx.moveTo(0, barb2Y);
        ctx.lineTo(-barb2Len * 0.7, barb2Y - barb2Len * 0.7);
        ctx.moveTo(0, barb2Y);
        ctx.lineTo(barb2Len * 0.7, barb2Y - barb2Len * 0.7);
      }
      ctx.stroke();
      ctx.restore();
    }
  };

  if (mode === "light") {
    drawBranches("rgba(65, 104, 148, 0.34)", 4.4);
  }
  drawBranches("#ffffff", ornate ? 2.4 : 2.8);

  // Subtle crystalline center hexagon.
  ctx.fillStyle = "#ffffff";
  ctx.beginPath();
  ctx.arc(0, 0, 3.2, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
  return canvas;
}

function drawSnowDiamondGlint(mode: AppearanceMode): HTMLCanvasElement {
  const { canvas, ctx } = createOffscreen();
  const half = SPRITE_SIZE / 2;
  const glow = ctx.createRadialGradient(half, half, 0, half, half, half * 0.85);
  glow.addColorStop(0, "rgba(255, 255, 255, 0.95)");
  glow.addColorStop(0.35, "rgba(224, 243, 255, 0.45)");
  glow.addColorStop(1, "rgba(224, 243, 255, 0)");
  ctx.fillStyle = glow;
  ctx.beginPath();
  ctx.arc(half, half, half * 0.85, 0, Math.PI * 2);
  ctx.fill();

  ctx.save();
  ctx.translate(half, half);
  ctx.beginPath();
  const outer = half * 0.62;
  const inner = half * 0.16;
  for (let i = 0; i < 8; i++) {
    const r = i % 2 === 0 ? outer : inner;
    const angle = (i * Math.PI) / 4;
    const px = Math.cos(angle) * r;
    const py = Math.sin(angle) * r;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
  if (mode === "light") {
    ctx.strokeStyle = "rgba(65, 104, 148, 0.25)";
    ctx.lineWidth = 2;
    ctx.stroke();
  }
  ctx.fillStyle = "#ffffff";
  ctx.fill();
  ctx.restore();
  return canvas;
}

function drawLeaf(color: string, maple: boolean): HTMLCanvasElement {
  const { canvas, ctx } = createOffscreen();
  const half = SPRITE_SIZE / 2;
  ctx.save();
  ctx.translate(half, half);

  ctx.beginPath();
  if (maple) {
    ctx.moveTo(0, -23);
    ctx.quadraticCurveTo(6, -12, 16, -14);
    ctx.quadraticCurveTo(13, -4, 22, 1);
    ctx.quadraticCurveTo(11, 5, 12, 14);
    ctx.quadraticCurveTo(4, 10, 0, 16);
    ctx.quadraticCurveTo(-4, 10, -12, 14);
    ctx.quadraticCurveTo(-11, 5, -22, 1);
    ctx.quadraticCurveTo(-13, -4, -16, -14);
    ctx.quadraticCurveTo(-6, -12, 0, -23);
  } else {
    ctx.moveTo(0, -24);
    ctx.bezierCurveTo(15, -14, 18, 4, 0, 18);
    ctx.bezierCurveTo(-18, 4, -15, -14, 0, -24);
  }
  ctx.closePath();

  const grad = ctx.createLinearGradient(-16, -20, 16, 18);
  grad.addColorStop(0, color);
  grad.addColorStop(1, color);
  ctx.fillStyle = grad;
  ctx.fill();

  // Subtle translucent highlight half and midrib vein.
  ctx.save();
  ctx.clip();
  ctx.fillStyle = "rgba(255, 245, 220, 0.22)";
  ctx.fillRect(-26, -26, 26, 52);
  ctx.restore();

  ctx.strokeStyle = "rgba(255, 245, 220, 0.42)";
  ctx.lineWidth = 1.6;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(0, -17);
  ctx.lineTo(0, 22);
  ctx.moveTo(0, -4);
  ctx.lineTo(8, -10);
  ctx.moveTo(0, 2);
  ctx.lineTo(-8, -4);
  ctx.stroke();

  ctx.restore();
  return canvas;
}

function drawPetal(color: string): HTMLCanvasElement {
  const { canvas, ctx } = createOffscreen();
  const half = SPRITE_SIZE / 2;
  ctx.save();
  ctx.translate(half, half);

  ctx.beginPath();
  ctx.moveTo(0, 18);
  ctx.bezierCurveTo(15, 10, 17, -10, 5, -20);
  ctx.quadraticCurveTo(0, -14, -5, -20);
  ctx.bezierCurveTo(-17, -10, -15, 10, 0, 18);
  ctx.closePath();

  const grad = ctx.createRadialGradient(0, 8, 2, 0, -4, 24);
  grad.addColorStop(0, "#ffffff");
  grad.addColorStop(0.55, color);
  grad.addColorStop(1, color);
  ctx.fillStyle = grad;
  ctx.fill();

  ctx.strokeStyle = "rgba(255, 255, 255, 0.35)";
  ctx.lineWidth = 1.2;
  ctx.stroke();
  ctx.restore();
  return canvas;
}

function drawSpark(color: string): HTMLCanvasElement {
  const { canvas, ctx } = createOffscreen();
  const half = SPRITE_SIZE / 2;
  const radius = half * 0.92;

  const halo = ctx.createRadialGradient(half, half, 0, half, half, radius);
  halo.addColorStop(0, "#ffffff");
  halo.addColorStop(0.28, color);
  halo.addColorStop(0.64, `${color}88`);
  halo.addColorStop(1, `${color}00`);

  ctx.fillStyle = halo;
  ctx.beginPath();
  ctx.arc(half, half, radius, 0, Math.PI * 2);
  ctx.fill();
  return canvas;
}

function drawHeart(color: string): HTMLCanvasElement {
  const { canvas, ctx } = createOffscreen();
  const half = SPRITE_SIZE / 2;
  ctx.save();
  ctx.translate(half, half + 2);

  // Soft warm glow behind heart.
  const glow = ctx.createRadialGradient(0, -2, 2, 0, -2, 26);
  glow.addColorStop(0, `${color}55`);
  glow.addColorStop(1, `${color}00`);
  ctx.fillStyle = glow;
  ctx.beginPath();
  ctx.arc(0, -2, 26, 0, Math.PI * 2);
  ctx.fill();

  ctx.beginPath();
  ctx.moveTo(0, 16);
  ctx.bezierCurveTo(-22, 2, -24, -18, -10, -20);
  ctx.bezierCurveTo(-3, -21, 0, -14, 0, -11);
  ctx.bezierCurveTo(0, -14, 3, -21, 10, -20);
  ctx.bezierCurveTo(24, -18, 22, 2, 0, 16);
  ctx.closePath();

  const fill = ctx.createRadialGradient(-6, -10, 2, 0, 0, 24);
  fill.addColorStop(0, "#ffffffcc");
  fill.addColorStop(0.35, color);
  fill.addColorStop(1, color);
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.restore();
  return canvas;
}

function drawConfetti(color: string, diamond: boolean): HTMLCanvasElement {
  const { canvas, ctx } = createOffscreen();
  const half = SPRITE_SIZE / 2;
  ctx.save();
  ctx.translate(half, half);

  if (diamond) {
    ctx.beginPath();
    ctx.moveTo(0, -18);
    ctx.lineTo(13, 0);
    ctx.lineTo(0, 18);
    ctx.lineTo(-13, 0);
    ctx.closePath();
  } else {
    ctx.beginPath();
    ctx.roundRect(-16, -9, 32, 18, 4);
  }

  const grad = ctx.createLinearGradient(-16, -14, 16, 14);
  grad.addColorStop(0, color);
  grad.addColorStop(0.48, "#ffffff");
  grad.addColorStop(0.62, color);
  grad.addColorStop(1, color);
  ctx.fillStyle = grad;
  ctx.fill();
  ctx.restore();
  return canvas;
}

export function buildSpriteSheet(
  effect: EffectKind,
  mode: AppearanceMode,
): SpriteSheet {
  const colors = EFFECT_SPECS[effect].palettes[mode];
  switch (effect) {
    case "snow": {
      return [
        drawSoftSnowPuff(mode, 0.14, false),
        drawSoftSnowPuff(mode, 0.22, false),
        drawSnowCrystal(mode, false),
        drawSnowCrystal(mode, true),
        drawSnowDiamondGlint(mode),
        drawSoftSnowPuff(mode, 0.16, true),
      ];
    }
    case "leaves": {
      const sheets: HTMLCanvasElement[] = [];
      for (const color of colors) {
        sheets.push(drawLeaf(color, true), drawLeaf(color, false));
      }
      return sheets;
    }
    case "petals": {
      return colors.map((color) => drawPetal(color));
    }
    case "sparks": {
      return colors.map((color) => drawSpark(color));
    }
    case "hearts": {
      return colors.map((color) => drawHeart(color));
    }
    case "confetti": {
      const sheets: HTMLCanvasElement[] = [];
      for (const color of colors) {
        sheets.push(drawConfetti(color, false), drawConfetti(color, true));
      }
      return sheets;
    }
    case "ghosts": {
      return [];
    }
  }
}

export function drawGhost(
  ctx: CanvasRenderingContext2D,
  size: number,
  wavePhase: number,
): void {
  const w = size * 0.82;
  const h = size * 1.12;
  const halfW = w / 2;
  const halfH = h / 2;

  // Ethereal violet aura behind the ghost.
  const aura = ctx.createRadialGradient(0, -halfH * 0.1, 2, 0, 0, size * 0.85);
  aura.addColorStop(0, "rgba(218, 186, 250, 0.45)");
  aura.addColorStop(1, "rgba(218, 186, 250, 0)");
  ctx.fillStyle = aura;
  ctx.beginPath();
  ctx.arc(0, 0, size * 0.85, 0, Math.PI * 2);
  ctx.fill();

  // Translucent misty ghost body with gently undulating wavy hem.
  const bodyGrad = ctx.createLinearGradient(0, -halfH, 0, halfH);
  bodyGrad.addColorStop(0, "rgba(248, 242, 255, 0.95)");
  bodyGrad.addColorStop(0.68, "rgba(232, 218, 252, 0.82)");
  bodyGrad.addColorStop(1, "rgba(215, 194, 245, 0.25)");

  ctx.beginPath();
  ctx.arc(0, -halfH + halfW, halfW, Math.PI, 0, false);
  ctx.lineTo(halfW, halfH * 0.72);

  const lobes = 3;
  const step = w / lobes;
  for (let i = 0; i < lobes; i++) {
    const startX = halfW - i * step;
    const midX = startX - step * 0.5;
    const endX = startX - step;
    const wave = Math.sin(wavePhase + i * 1.7) * (size * 0.08);
    ctx.quadraticCurveTo(midX, halfH + wave, endX, halfH * 0.74 - wave * 0.5);
  }
  ctx.closePath();
  ctx.fillStyle = bodyGrad;
  ctx.fill();

  // Expressive dark eyes.
  const eyeY = -halfH + halfW * 0.92;
  const eyeSpacing = halfW * 0.34;
  const eyeRx = Math.max(1.5, size * 0.065);
  const eyeRy = Math.max(2, size * 0.095);
  ctx.fillStyle = "#2b1c36";
  ctx.beginPath();
  ctx.ellipse(-eyeSpacing, eyeY, eyeRx, eyeRy, 0, 0, Math.PI * 2);
  ctx.ellipse(eyeSpacing, eyeY, eyeRx, eyeRy, 0, 0, Math.PI * 2);
  ctx.fill();
}
