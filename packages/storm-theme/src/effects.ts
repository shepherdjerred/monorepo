import {
  accumulateDrift,
  createCapBins,
  createDriftHeights,
  drawAtmosphericMist,
  drawBottomDriftAndPuffs,
  drawPerchedFoliage,
  drawSnowCap,
  stepPuffs,
  stepSnowCapBrushOff,
  type BrushPuff,
  type LedgeRect,
} from "./effects-ledges.ts";
import {
  createParticles,
  edgeOpacity,
  rescaleParticles,
  stepParticles,
  type ClickGust,
  type Particle,
  type PointerWake,
  type ViewportBounds,
} from "./effects-model.ts";
import {
  EFFECT_SPECS,
  type AppearanceMode,
  type EffectKind,
} from "./effects-specs.ts";
import {
  buildSpriteSheet,
  drawGhost,
  type SpriteSheet,
} from "./effects-sprites.ts";

export type EffectsController = {
  update: (
    effect: EffectKind | null,
    mode: AppearanceMode,
    active: boolean,
  ) => void;
  setPaused: (paused: boolean) => void;
  destroy: () => void;
};

type CanvasSurface = {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
};

type RenderContext = {
  readonly effect: EffectKind;
  readonly sprites: SpriteSheet;
  readonly height: number;
  readonly edgeFadePx: number;
};

const MAX_DPR = 2;
const LEDGE_SELECTOR =
  ".p-body-pageContent, .p-body-sidebar .block-container, .p-body-header, .stormDocsMain, .stormDocsBlock, [data-storm-ledge]";
const STICKY_HEADER_SELECTOR = ".stormDocsPageHeader, .p-navSticky, .p-header";

function attachCanvas(container: HTMLElement): CanvasSurface | null {
  const canvas = document.createElement("canvas");
  canvas.setAttribute("aria-hidden", "true");
  const ctx = canvas.getContext("2d");
  if (ctx === null) return null;
  container.replaceChildren(canvas);
  return { canvas, ctx };
}

function sizeSurface(
  surface: CanvasSurface,
  bounds: ViewportBounds,
  dpr: number,
): void {
  const pixelWidth = Math.max(1, Math.round(bounds.width * dpr));
  const pixelHeight = Math.max(1, Math.round(bounds.height * dpr));
  if (
    surface.canvas.width !== pixelWidth ||
    surface.canvas.height !== pixelHeight
  ) {
    surface.canvas.width = pixelWidth;
    surface.canvas.height = pixelHeight;
  }
  surface.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
}

function measureHeaderBottom(): number {
  let bottom = 0;
  for (const el of document.querySelectorAll<HTMLElement>(
    STICKY_HEADER_SELECTOR,
  )) {
    const r = el.getBoundingClientRect();
    if (r.height > 0 && r.top <= 4 && r.bottom > bottom) bottom = r.bottom;
  }
  return bottom;
}

function visibleLedges(headerBottom: number, viewportHeight: number) {
  const results: { panel: HTMLElement; rect: LedgeRect }[] = [];
  for (const panel of document.querySelectorAll<HTMLElement>(LEDGE_SELECTOR)) {
    if (panel.offsetParent === null) continue;
    const r = panel.getBoundingClientRect();
    if (
      r.width < 120 ||
      r.top > viewportHeight + 16 ||
      r.top < headerBottom - 18
    ) {
      continue;
    }
    results.push({
      panel,
      rect: { left: r.left, right: r.right, top: r.top, width: r.width },
    });
  }
  return results;
}

function drawParticle(
  ctx: CanvasRenderingContext2D,
  particle: Particle,
  render: RenderContext,
): void {
  const fade = edgeOpacity(particle.y, render.height, render.edgeFadePx);
  if (fade <= 0.01) return;

  let dynamicAlpha = particle.alpha * fade;
  let scaleY = 1;

  switch (render.effect) {
    case "sparks": {
      const pulse = 0.42 + 0.58 * (0.5 + 0.5 * Math.sin(particle.flutterPhase));
      dynamicAlpha *= pulse;
      break;
    }
    case "snow": {
      const shimmer = 0.86 + 0.14 * Math.sin(particle.flutterPhase);
      dynamicAlpha *= shimmer;
      break;
    }
    case "leaves":
    case "petals": {
      scaleY = 0.52 + 0.48 * Math.abs(Math.cos(particle.flutterPhase));
      break;
    }
    case "confetti": {
      scaleY = 0.24 + 0.76 * Math.abs(Math.cos(particle.flutterPhase));
      break;
    }
    case "hearts":
    case "ghosts": {
      break;
    }
  }

  if (dynamicAlpha <= 0.01) return;

  ctx.save();
  ctx.globalAlpha = dynamicAlpha;
  ctx.translate(particle.x, particle.y);
  if (particle.rotation !== 0) ctx.rotate(particle.rotation);
  if (scaleY !== 1) ctx.scale(1, scaleY);

  if (render.effect === "ghosts") {
    drawGhost(ctx, particle.size, particle.flutterPhase);
  } else {
    const sprite = render.sprites[particle.variant % render.sprites.length];
    if (sprite !== undefined) {
      const half = particle.size / 2;
      ctx.drawImage(sprite, -half, -half, particle.size, particle.size);
    }
  }
  ctx.restore();
}

export function createEffectsController(
  backdropLayer: HTMLElement,
  ledgeLayer: HTMLElement,
): EffectsController {
  let backdrop: CanvasSurface | null = null;
  let ledges: CanvasSurface | null = null;
  let currentEffect: EffectKind | null = null;
  let currentMode: AppearanceMode = "dark";
  let isActive = false;
  let isPaused = false;
  let particles: Particle[] = [];
  let driftHeights: number[] = createDriftHeights();
  const puffs: BrushPuff[] = [];
  const clickGusts: ClickGust[] = [];
  const panelCaps = new WeakMap<HTMLElement, Float32Array>();
  const pointer: PointerWake = {
    x: -9999,
    y: -9999,
    vx: 0,
    vy: 0,
    active: false,
  };
  let sprites: SpriteSheet = [];
  let spriteCacheKey = "";
  let frameId: number | null = null;
  let lastTimestamp = 0;
  let elapsedSeconds = 0;
  let viewport: ViewportBounds = { width: 0, height: 0 };

  function getPanelCap(panel: HTMLElement): Float32Array {
    let cap = panelCaps.get(panel);
    if (cap === undefined) {
      cap = createCapBins();
      panelCaps.set(panel, cap);
    }
    return cap;
  }

  function clearLayers() {
    if (backdrop !== null) {
      backdrop.ctx.clearRect(0, 0, viewport.width, viewport.height);
    }
    if (ledges !== null) {
      ledges.ctx.clearRect(0, 0, viewport.width, viewport.height);
    }
  }

  function stopLoop() {
    if (frameId !== null) {
      cancelAnimationFrame(frameId);
      frameId = null;
    }
    lastTimestamp = 0;
  }

  function syncViewport(reseedIfNeeded: boolean) {
    const next: ViewportBounds = {
      width: Math.max(1, globalThis.innerWidth),
      height: Math.max(1, globalThis.innerHeight),
    };
    const dpr = Math.min(globalThis.devicePixelRatio || 1, MAX_DPR);

    if (backdrop !== null) sizeSurface(backdrop, next, dpr);
    if (ledges !== null) sizeSurface(ledges, next, dpr);

    if (reseedIfNeeded && currentEffect !== null && viewport.width > 0) {
      const crossed = viewport.width < 800 !== next.width < 800;
      if (crossed) particles = createParticles(currentEffect, next);
      else rescaleParticles(particles, viewport, next);
    }

    viewport = next;
  }

  function renderPanelLedges(
    ctx: CanvasRenderingContext2D,
    style: "snow" | "leaves" | "petals",
    headerBottom: number,
    dt: number,
  ) {
    for (const { panel, rect } of visibleLedges(
      headerBottom,
      viewport.height,
    )) {
      const bins = getPanelCap(panel);
      const input = { rect, pointer, clickGusts, dt, puffs };
      if (style === "snow") {
        stepSnowCapBrushOff(bins, input);
        drawSnowCap(ctx, rect, bins, currentMode);
      } else {
        drawPerchedFoliage(ctx, { rect, bins, style, sprites, input });
      }
    }
  }

  function renderLedgeSurface(dt: number) {
    if (currentEffect === null || ledges === null) return;
    const style = EFFECT_SPECS[currentEffect].ledgeStyle;
    const ctx = ledges.ctx;
    ctx.clearRect(0, 0, viewport.width, viewport.height);
    if (style === "none" && puffs.length === 0) return;

    const headerBottom = measureHeaderBottom();
    ctx.save();
    if (headerBottom > 0) {
      ctx.beginPath();
      ctx.rect(
        0,
        headerBottom,
        viewport.width,
        Math.max(0, viewport.height - headerBottom),
      );
      ctx.clip();
    }

    if (style !== "none") {
      renderPanelLedges(ctx, style, headerBottom, dt);
    }

    stepPuffs(puffs, dt);
    drawBottomDriftAndPuffs(ctx, {
      style,
      mode: currentMode,
      bounds: viewport,
      headerBottom,
      driftHeights,
      puffs,
    });
    ctx.restore();
  }

  function renderFrame(dt: number) {
    if (currentEffect === null || backdrop === null || ledges === null) return;
    const spec = EFFECT_SPECS[currentEffect];
    backdrop.ctx.clearRect(0, 0, viewport.width, viewport.height);
    drawAtmosphericMist(backdrop.ctx, currentEffect, viewport, elapsedSeconds);

    const render: RenderContext = {
      effect: currentEffect,
      sprites,
      height: viewport.height,
      edgeFadePx: spec.edgeFadePx,
    };
    for (const particle of particles) {
      drawParticle(backdrop.ctx, particle, render);
    }
    renderLedgeSurface(dt);
  }

  function decayInteractions(dt: number) {
    const pointerDecay = Math.pow(0.05, dt);
    pointer.vx *= pointerDecay;
    pointer.vy *= pointerDecay;
    for (let i = clickGusts.length - 1; i >= 0; i--) {
      const gust = clickGusts[i];
      if (gust === undefined) continue;
      gust.age += dt;
      if (gust.age >= gust.maxAge) clickGusts.splice(i, 1);
    }
  }

  function tick(timestamp: number) {
    frameId = null;
    if (!isActive || isPaused || currentEffect === null) return;

    const rawDt =
      lastTimestamp === 0 ? 1 / 60 : (timestamp - lastTimestamp) / 1000;
    lastTimestamp = timestamp;
    const dt = Math.min(0.05, Math.max(0, rawDt));
    elapsedSeconds += dt;
    decayInteractions(dt);

    const style = EFFECT_SPECS[currentEffect].ledgeStyle;
    stepParticles(particles, {
      effect: currentEffect,
      bounds: viewport,
      timeSeconds: elapsedSeconds,
      rawDtSeconds: dt,
      pointer,
      clickGusts,
      onGroundHit:
        style === "none"
          ? undefined
          : (x) => {
              accumulateDrift(driftHeights, x, viewport.width);
            },
    });
    renderFrame(dt);
    frameId = requestAnimationFrame(tick);
  }

  function startLoop() {
    if (frameId !== null || !isActive || isPaused || currentEffect === null) {
      return;
    }
    lastTimestamp = 0;
    renderFrame(1 / 60);
    frameId = requestAnimationFrame(tick);
  }

  function onResize() {
    if (!isActive || currentEffect === null) return;
    syncViewport(true);
    renderFrame(0);
  }

  function onPointerMove(event: PointerEvent) {
    if (!isActive || isPaused) return;
    if (pointer.active) {
      pointer.vx = Math.max(
        -600,
        Math.min(600, (event.clientX - pointer.x) * 14),
      );
      pointer.vy = Math.max(
        -600,
        Math.min(600, (event.clientY - pointer.y) * 14),
      );
    }
    pointer.x = event.clientX;
    pointer.y = event.clientY;
    pointer.active = true;
  }

  function onPointerLeave() {
    pointer.active = false;
  }

  function onPointerDown(event: PointerEvent) {
    if (!isActive || isPaused || clickGusts.length >= 6) return;
    clickGusts.push({
      x: event.clientX,
      y: event.clientY,
      age: 0,
      maxAge: 0.95,
    });
  }

  function resetState() {
    isActive = false;
    currentEffect = null;
    particles = [];
    puffs.length = 0;
    clickGusts.length = 0;
    backdropLayer.replaceChildren();
    ledgeLayer.replaceChildren();
    backdrop = null;
    ledges = null;
  }

  globalThis.addEventListener("resize", onResize, { passive: true });
  globalThis.addEventListener("pointermove", onPointerMove, { passive: true });
  globalThis.addEventListener("pointerleave", onPointerLeave, {
    passive: true,
  });
  globalThis.addEventListener("pointerdown", onPointerDown, { passive: true });

  return {
    update(effect, mode, active) {
      const shouldRun = active && effect !== null;
      for (const el of [backdropLayer, ledgeLayer]) {
        el.dataset["stormEffect"] = effect ?? "none";
        el.dataset["stormEffectsActive"] = String(shouldRun);
      }

      if (!shouldRun) {
        stopLoop();
        clearLayers();
        resetState();
        return;
      }

      backdrop ??= attachCanvas(backdropLayer);
      ledges ??= attachCanvas(ledgeLayer);
      if (backdrop === null || ledges === null) {
        isActive = false;
        return;
      }

      const effectChanged = currentEffect !== effect;
      const modeChanged = currentMode !== mode;
      currentEffect = effect;
      currentMode = mode;
      isActive = true;
      syncViewport(false);

      const nextCacheKey = `${effect}:${mode}`;
      if (spriteCacheKey !== nextCacheKey) {
        sprites = buildSpriteSheet(effect, mode);
        spriteCacheKey = nextCacheKey;
      }

      if (effectChanged || particles.length === 0) {
        elapsedSeconds = 0;
        puffs.length = 0;
        driftHeights = createDriftHeights();
        particles = createParticles(effect, viewport);
      } else if (modeChanged) {
        renderFrame(0);
      }

      startLoop();
    },

    setPaused(paused) {
      isPaused = paused;
      if (paused) stopLoop();
      else startLoop();
    },

    destroy() {
      stopLoop();
      globalThis.removeEventListener("resize", onResize);
      globalThis.removeEventListener("pointermove", onPointerMove);
      globalThis.removeEventListener("pointerleave", onPointerLeave);
      globalThis.removeEventListener("pointerdown", onPointerDown);
      resetState();
    },
  };
}
