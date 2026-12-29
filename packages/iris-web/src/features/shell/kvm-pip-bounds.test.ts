import { describe, expect, it } from "vitest";
import {
  clampPipBounds,
  computeNextPipBounds,
  defaultPipBounds,
  expandedPipBounds,
  heightForPipWidth,
  KVM_PIP_ASPECT_RATIO,
  KVM_PIP_HEADER_PX,
} from "#src/features/shell/kvm-pip-bounds.ts";

function bodyRatio(bounds: { width: number; height: number }): number {
  return bounds.width / (bounds.height - KVM_PIP_HEADER_PX);
}

describe("kvm-pip-bounds 16:9 aspect ratio", () => {
  it("keeps default, clamped, and expanded bounds locked to 16:9 body ratio", () => {
    for (const b of [
      defaultPipBounds(),
      expandedPipBounds(),
      clampPipBounds({ x: 100, y: 100, width: 640, height: 999 }),
    ]) {
      expect(b.height).toBe(heightForPipWidth(b.width));
      expect(Math.abs(bodyRatio(b) - KVM_PIP_ASPECT_RATIO)).toBeLessThan(0.02);
    }
  });

  it("maintains 16:9 aspect ratio when resizing from edges and corners", () => {
    const origin = clampPipBounds({ x: 400, y: 200, width: 576, height: 362 });
    const widerE = computeNextPipBounds(
      { kind: "resize", edge: "e", startX: 976, startY: 300, origin },
      1136,
      300,
    );
    expect(widerE.width).toBe(736);
    expect(widerE.height).toBe(heightForPipWidth(736));

    const tallerS = computeNextPipBounds(
      { kind: "resize", edge: "s", startX: 600, startY: 562, origin },
      600,
      652,
    );
    expect(tallerS.width).toBeGreaterThan(origin.width);
    expect(tallerS.height).toBe(heightForPipWidth(tallerS.width));

    const draggedW = computeNextPipBounds(
      { kind: "resize", edge: "w", startX: 400, startY: 300, origin },
      300,
      300,
    );
    expect(draggedW.x + draggedW.width).toBe(origin.x + origin.width);
    expect(draggedW.height).toBe(heightForPipWidth(draggedW.width));
  });
});
