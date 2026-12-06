import { describe, expect, test } from "vitest";
import { themeCatalog } from "#src/catalog.ts";
import {
  accumulateDrift,
  createCapBins,
  createDriftHeights,
  MAX_DRIFT_HEIGHT,
  stepPuffs,
  stepSnowCapBrushOff,
  type BrushPuff,
} from "#src/effects-ledges.ts";
import {
  createParticles,
  edgeOpacity,
  MAX_DT_SECONDS,
  particleCountForViewport,
  rescaleParticles,
  stepParticles,
  windAt,
} from "#src/effects-model.ts";
import { EFFECT_KINDS, EFFECT_SPECS } from "#src/effects-specs.ts";

describe("storm seasonal effects model (C+D)", () => {
  test("every catalog theme effect maps to a valid spec with mist and ledge settings", () => {
    for (const theme of themeCatalog.themes) {
      if (theme.effect === null) continue;
      const spec = EFFECT_SPECS[theme.effect];
      expect(spec.desktopCount).toBeGreaterThan(0);
      expect(spec.mobileCount).toBeGreaterThan(0);
      expect(spec.mistColors).toHaveLength(2);
      expect(spec.palettes.light.length).toBeGreaterThan(0);
      expect(spec.palettes.dark.length).toBeGreaterThan(0);
    }
    expect(EFFECT_SPECS.snow.ledgeStyle).toBe("snow");
    expect(EFFECT_SPECS.leaves.ledgeStyle).toBe("leaves");
    expect(EFFECT_SPECS.petals.ledgeStyle).toBe("petals");
    expect(EFFECT_SPECS.ghosts.ledgeStyle).toBe("none");
  });

  test("scales particle counts sensibly across mobile, desktop, and empty viewports", () => {
    for (const effect of EFFECT_KINDS) {
      expect(particleCountForViewport(effect, { width: 0, height: 900 })).toBe(
        0,
      );
      expect(particleCountForViewport(effect, { width: 1440, height: 0 })).toBe(
        0,
      );

      const mobile = particleCountForViewport(effect, {
        width: 390,
        height: 844,
      });
      const desktop = particleCountForViewport(effect, {
        width: 1440,
        height: 900,
      });
      const wide = particleCountForViewport(effect, {
        width: 2560,
        height: 1440,
      });

      expect(mobile).toBe(EFFECT_SPECS[effect].mobileCount);
      expect(desktop).toBe(EFFECT_SPECS[effect].desktopCount);
      expect(wide).toBeGreaterThanOrEqual(desktop);
      expect(wide).toBeLessThanOrEqual(
        Math.ceil(EFFECT_SPECS[effect].desktopCount * 1.35),
      );
    }
  });

  test("concentrates desktop particles in the visible scenic margins around the centered column", () => {
    const snow = createParticles("snow", { width: 1440, height: 900 });
    expect(snow.length).toBe(EFFECT_SPECS.snow.desktopCount);

    const marginFlakes = snow.filter((p) => p.x < 180 || p.x > 1260);
    expect(marginFlakes.length).toBeGreaterThan(snow.length * 0.7);
  });

  test("advances physics cleanly, wraps viewport bounds, and clamps huge dt jumps", () => {
    const bounds = { width: 1440, height: 900 };
    for (const effect of EFFECT_KINDS) {
      const particles = createParticles(effect, bounds);
      const initialPositions = particles.map((p) => ({ x: p.x, y: p.y }));

      for (let frame = 0; frame < 300; frame++) {
        stepParticles(particles, {
          effect,
          bounds,
          timeSeconds: frame / 60,
          rawDtSeconds: 1 / 60,
        });
      }

      const moved = particles.filter((p, index) => {
        const start = initialPositions[index];
        return start !== undefined && (p.x !== start.x || p.y !== start.y);
      });
      expect(moved.length).toBe(particles.length);

      for (const p of particles) {
        expect(Number.isFinite(p.x)).toBe(true);
        expect(Number.isFinite(p.y)).toBe(true);
        expect(Number.isFinite(p.rotation)).toBe(true);
        expect(Number.isFinite(p.flutterPhase)).toBe(true);
        expect(p.x).toBeGreaterThanOrEqual(-150);
        expect(p.x).toBeLessThanOrEqual(1590);
        expect(p.y).toBeGreaterThanOrEqual(-150);
        expect(p.y).toBeLessThanOrEqual(1050);
      }

      const clampedA = createParticles(effect, bounds);
      const clampedB = createParticles(effect, bounds);
      stepParticles(clampedA, {
        effect,
        bounds,
        timeSeconds: 10,
        rawDtSeconds: 60,
      });
      stepParticles(clampedB, {
        effect,
        bounds,
        timeSeconds: 10,
        rawDtSeconds: MAX_DT_SECONDS,
      });
      expect(clampedA).toEqual(clampedB);
    }
  });

  test("swirls particles near an active pointer and reacts to click gusts", () => {
    const bounds = { width: 1440, height: 900 };
    const particles = createParticles("snow", bounds);
    const target = particles[0];
    expect(target).toBeDefined();
    if (target === undefined) return;
    target.x = 120;
    target.y = 300;
    target.pushVx = 0;
    target.pushVy = 0;

    stepParticles([target], {
      effect: "snow",
      bounds,
      timeSeconds: 1,
      rawDtSeconds: 1 / 60,
      pointer: { x: 100, y: 300, vx: 320, vy: -80, active: true },
      clickGusts: [{ x: 100, y: 300, age: 0.05, maxAge: 0.95 }],
    });

    expect(Math.hypot(target.pushVx, target.pushVy)).toBeGreaterThan(0.5);
  });

  test("brushes snow off card caps, emits gravity puffs, heals back, and caps bottom drift", () => {
    const bins = createCapBins();
    const initialMid = bins[12] ?? 0;
    const puffs: BrushPuff[] = [];
    const rect = { left: 200, right: 800, top: 240, width: 600 };

    stepSnowCapBrushOff(bins, {
      rect,
      pointer: { x: 500, y: 236, vx: 260, vy: 20, active: true },
      clickGusts: [],
      dt: 1 / 60,
      puffs,
    });

    expect(bins[12] ?? 1).toBeLessThan(initialMid);
    expect(puffs.length).toBeGreaterThan(0);

    const brushedHeight = bins[12] ?? 0;
    // Heal for 4 seconds with no pointer activity
    for (let step = 0; step < 240; step++) {
      stepSnowCapBrushOff(bins, {
        rect,
        pointer: { x: -999, y: -999, vx: 0, vy: 0, active: false },
        clickGusts: [],
        dt: 1 / 60,
        puffs,
      });
      stepPuffs(puffs, 1 / 60);
    }
    expect(bins[12] ?? 0).toBeGreaterThan(brushedHeight);
    expect(puffs.length).toBe(0);

    const drift = createDriftHeights();
    for (let i = 0; i < 400; i++) accumulateDrift(drift, 300, 1440);
    for (const h of drift) expect(h).toBeLessThanOrEqual(MAX_DRIFT_HEIGHT);
  });

  test("modulates wind smoothly, computes soft vertical edge fades, and rescales on resize", () => {
    const samples = [0, 4, 8, 12, 16, 20].map((t) => windAt("snow", t));
    expect(Math.max(...samples)).toBeGreaterThan(Math.min(...samples));

    expect(edgeOpacity(-100, 900, 50)).toBe(0);
    expect(edgeOpacity(450, 900, 50)).toBe(1);
    expect(edgeOpacity(1000, 900, 50)).toBe(0);

    const particles = createParticles("snow", { width: 1000, height: 500 });
    const first = particles[0];
    expect(first).toBeDefined();
    if (first === undefined) return;
    const expectedX = first.x * 2;
    const expectedY = first.y * 1.5;

    rescaleParticles(
      particles,
      { width: 1000, height: 500 },
      { width: 2000, height: 750 },
    );
    expect(first.x).toBeCloseTo(expectedX, 6);
    expect(first.y).toBeCloseTo(expectedY, 6);
  });
});
