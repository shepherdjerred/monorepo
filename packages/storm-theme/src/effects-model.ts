import { EFFECT_SPECS, type EffectKind } from "./effects-specs.ts";

export type Particle = {
  x: number;
  y: number;
  depth: number;
  variant: number;
  size: number;
  vx: number;
  vy: number;
  swayAmp: number;
  swayFreq: number;
  swayPhase: number;
  rotation: number;
  spin: number;
  flutterPhase: number;
  flutterSpeed: number;
  alpha: number;
  windFactor: number;
  pushVx: number;
  pushVy: number;
};

export type ViewportBounds = {
  readonly width: number;
  readonly height: number;
};

export type PointerWake = {
  x: number;
  y: number;
  vx: number;
  vy: number;
  active: boolean;
};

export type ClickGust = {
  readonly x: number;
  readonly y: number;
  age: number;
  readonly maxAge: number;
};

export type StepInput = {
  readonly effect: EffectKind;
  readonly bounds: ViewportBounds;
  readonly timeSeconds: number;
  readonly rawDtSeconds: number;
  readonly pointer?: PointerWake | undefined;
  readonly clickGusts?: readonly ClickGust[] | undefined;
  readonly onGroundHit?: ((x: number) => void) | undefined;
};

export const MAX_DT_SECONDS = 0.05;
const REFERENCE_AREA = 1440 * 900;
const MOBILE_BREAKPOINT = 800;
const MARGIN_WEIGHT_BREAKPOINT = 1100;
const CONTENT_HALF_WIDTH = 585;
const WAKE_RADIUS = 170;
const WAKE_STRENGTH = 225;
const CLICK_RING_SPEED = 380;

export function lerp(min: number, max: number, t: number): number {
  return min + (max - min) * t;
}

export function createRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d_2b_79_f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
}

function hashSeed(effect: EffectKind): number {
  let hash = 2_166_136_261;
  for (let index = 0; index < effect.length; index++) {
    hash ^= effect.codePointAt(index) ?? 0;
    hash = Math.imul(hash, 16_777_619);
  }
  return hash >>> 0;
}

export function particleCountForViewport(
  effect: EffectKind,
  bounds: ViewportBounds,
): number {
  const spec = EFFECT_SPECS[effect];
  if (bounds.width <= 0 || bounds.height <= 0) return 0;
  if (bounds.width < MOBILE_BREAKPOINT) return spec.mobileCount;
  const areaScale = Math.min(
    1.35,
    Math.max(0.75, (bounds.width * bounds.height) / REFERENCE_AREA),
  );
  return Math.max(spec.mobileCount, Math.round(spec.desktopCount * areaScale));
}

export function marginWeightedX(
  width: number,
  margin: number,
  random: () => number,
): number {
  if (width > MARGIN_WEIGHT_BREAKPOINT) {
    const contentHalf = Math.min(width * 0.41, CONTENT_HALF_WIDTH);
    const leftEdge = width / 2 - contentHalf;
    const rightEdge = width / 2 + contentHalf;
    const roll = random();
    if (roll < 0.44) return lerp(-margin, leftEdge + 36, random());
    if (roll < 0.88) return lerp(rightEdge - 36, width + margin, random());
    return lerp(leftEdge, rightEdge, random());
  }
  return lerp(-margin, width + margin, random());
}

function pickSnowVariant(depth: number, roll: number): number {
  if (depth < 0.38) return roll < 0.78 ? 0 : 4;
  if (roll < 0.34) return 1;
  if (roll < 0.64) return 2;
  if (roll < 0.86) return 3;
  return 5;
}

function initialRotation(effect: EffectKind, random: () => number): number {
  return effect === "hearts" || effect === "ghosts" || effect === "sparks"
    ? 0
    : random() * Math.PI * 2;
}

function buildParticle(
  effect: EffectKind,
  bounds: ViewportBounds,
  random: () => number,
): Particle {
  const spec = EFFECT_SPECS[effect];
  const depth = lerp(0.08, 1, random());
  const sizeBias = Math.pow(depth, effect === "snow" ? 1.1 : 0.9);
  const size =
    lerp(spec.sizeRange[0], spec.sizeRange[1], sizeBias) *
    lerp(0.88, 1.12, random());
  const baseSpeed =
    lerp(spec.speedRange[0], spec.speedRange[1], depth) *
    lerp(0.84, 1.16, random());
  const margin = Math.max(size * 2.4, 34);

  return {
    x: marginWeightedX(bounds.width, margin, random),
    y: lerp(-margin, bounds.height + margin, random()),
    depth,
    variant:
      effect === "snow"
        ? pickSnowVariant(depth, random())
        : Math.floor(random() * spec.variantCount),
    size,
    vx: lerp(-6, 6, random()),
    vy: spec.direction === "down" ? baseSpeed : -baseSpeed,
    swayAmp:
      lerp(spec.swayAmpRange[0], spec.swayAmpRange[1], depth) *
      lerp(0.75, 1.25, random()),
    swayFreq: lerp(spec.swayFreqRange[0], spec.swayFreqRange[1], random()),
    swayPhase: random() * Math.PI * 2,
    rotation: initialRotation(effect, random),
    spin: lerp(spec.spinRange[0], spec.spinRange[1], random()),
    flutterPhase: random() * Math.PI * 2,
    flutterSpeed: lerp(
      spec.flutterSpeedRange[0],
      spec.flutterSpeedRange[1],
      random(),
    ),
    alpha: lerp(spec.alphaRange[0], spec.alphaRange[1], depth),
    windFactor: lerp(0.35, 1.15, depth),
    pushVx: 0,
    pushVy: 0,
  };
}

export function createParticles(
  effect: EffectKind,
  bounds: ViewportBounds,
): Particle[] {
  const count = particleCountForViewport(effect, bounds);
  if (count === 0) return [];
  const random = createRng(hashSeed(effect));
  const particles: Particle[] = [];
  for (let index = 0; index < count; index++) {
    particles.push(buildParticle(effect, bounds, random));
  }
  return particles;
}

export function windAt(effect: EffectKind, timeSeconds: number): number {
  const spec = EFFECT_SPECS[effect];
  const primary = Math.sin(timeSeconds * spec.windFreqA);
  const secondary = Math.sin(timeSeconds * spec.windFreqB + 1.3);
  return spec.windBase + spec.windGust * (0.65 * primary + 0.35 * secondary);
}

export function edgeOpacity(
  y: number,
  height: number,
  edgeFadePx: number,
): number {
  if (height <= 0 || edgeFadePx <= 0) return 1;
  const top = Math.min(1, Math.max(0, (y + edgeFadePx * 0.4) / edgeFadePx));
  const bottom = Math.min(
    1,
    Math.max(0, (height - y + edgeFadePx * 0.4) / edgeFadePx),
  );
  return Math.min(top, bottom);
}

function applyPointerImpulse(
  particle: Particle,
  pointer: PointerWake | undefined,
  clickGusts: readonly ClickGust[] | undefined,
  dt: number,
): void {
  if (pointer?.active === true) {
    const dx = particle.x - pointer.x;
    const dy = particle.y - pointer.y;
    const distSq = dx * dx + dy * dy;
    if (distSq < WAKE_RADIUS * WAKE_RADIUS && distSq > 4) {
      const dist = Math.sqrt(distSq);
      const falloff = 1 - dist / WAKE_RADIUS;
      const force = falloff * WAKE_STRENGTH * dt;
      particle.pushVx +=
        (dx / dist) * force * 0.8 -
        (dy / dist) * force * 0.65 +
        pointer.vx * falloff * 0.34 * dt;
      particle.pushVy +=
        (dy / dist) * force * 0.6 +
        (dx / dist) * force * 0.4 +
        pointer.vy * falloff * 0.34 * dt;
    }
  }
  if (clickGusts !== undefined) {
    for (const gust of clickGusts) {
      const dx = particle.x - gust.x;
      const dy = particle.y - gust.y;
      const dist = Math.hypot(dx, dy) || 1;
      if (Math.abs(dist - gust.age * CLICK_RING_SPEED) < 62) {
        const push = (1 - gust.age / gust.maxAge) * 280 * dt;
        particle.pushVx += (dx / dist) * push;
        particle.pushVy += (dy / dist) * push;
      }
    }
  }
  const damping = Math.pow(0.18, dt);
  particle.pushVx *= damping;
  particle.pushVy *= damping;
}

function nextRotation(
  particle: Particle,
  effect: EffectKind,
  motion: { swayAngle: number; horizontalVelocity: number; dt: number },
): number {
  switch (effect) {
    case "leaves": {
      return (
        Math.sin(motion.swayAngle) * 0.55 +
        Math.atan2(motion.horizontalVelocity, 160) * 0.6
      );
    }
    case "hearts": {
      return Math.sin(motion.swayAngle) * 0.22;
    }
    case "ghosts": {
      return Math.max(
        -0.18,
        Math.min(0.18, motion.horizontalVelocity * 0.0025),
      );
    }
    case "snow":
    case "petals":
    case "sparks":
    case "confetti": {
      return particle.rotation + particle.spin * motion.dt;
    }
  }
}

function wrapParticle(
  particle: Particle,
  options: {
    direction: "down" | "up";
    bounds: ViewportBounds;
    seed: number;
    onGroundHit: ((x: number) => void) | undefined;
  },
): void {
  const { direction, bounds, seed, onGroundHit } = options;
  const margin = Math.max(particle.size * 2.4, 34);
  if (direction === "down" && particle.y > bounds.height + margin) {
    onGroundHit?.(particle.x);
    particle.y = -margin;
    particle.x = marginWeightedX(bounds.width, margin, createRng(seed));
  } else if (direction === "up" && particle.y < -margin) {
    particle.y = bounds.height + margin;
    particle.x = marginWeightedX(bounds.width, margin, createRng(seed));
  }

  if (particle.x > bounds.width + margin) particle.x = -margin;
  else if (particle.x < -margin) particle.x = bounds.width + margin;
}

export function stepParticles(
  particles: readonly Particle[],
  input: StepInput,
): void {
  const { effect, bounds, timeSeconds, rawDtSeconds } = input;
  if (bounds.width <= 0 || bounds.height <= 0) return;
  const dt = Math.min(MAX_DT_SECONDS, Math.max(0, rawDtSeconds));
  if (dt === 0) return;

  const spec = EFFECT_SPECS[effect];
  const wind = windAt(effect, timeSeconds);
  const timeSeed = Math.round(timeSeconds * 1000);

  for (const [index, particle] of particles.entries()) {
    applyPointerImpulse(particle, input.pointer, input.clickGusts, dt);
    const swayAngle = timeSeconds * particle.swayFreq + particle.swayPhase;
    const swayVelocity =
      Math.cos(swayAngle) * particle.swayAmp +
      Math.sin(swayAngle * 0.53 + particle.depth * 4) *
        (particle.swayAmp * 0.35);
    const horizontalVelocity =
      particle.vx + wind * particle.windFactor + swayVelocity + particle.pushVx;
    const verticalVelocity = particle.vy + particle.pushVy;

    particle.x += horizontalVelocity * dt;
    particle.y += verticalVelocity * dt;
    particle.flutterPhase += particle.flutterSpeed * dt;
    particle.rotation = nextRotation(particle, effect, {
      swayAngle,
      horizontalVelocity,
      dt,
    });

    wrapParticle(particle, {
      direction: spec.direction,
      bounds,
      seed: timeSeed + index * 97,
      onGroundHit: input.onGroundHit,
    });
  }
}

export function rescaleParticles(
  particles: readonly Particle[],
  previous: ViewportBounds,
  next: ViewportBounds,
): void {
  if (
    previous.width <= 0 ||
    previous.height <= 0 ||
    next.width <= 0 ||
    next.height <= 0
  ) {
    return;
  }
  const scaleX = next.width / previous.width;
  const scaleY = next.height / previous.height;
  for (const particle of particles) {
    particle.x *= scaleX;
    particle.y *= scaleY;
  }
}
