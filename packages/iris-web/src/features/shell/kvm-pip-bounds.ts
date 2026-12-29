import { z } from "zod";

export type PipBounds = {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
};

export type ResizeEdge = "se" | "e" | "s" | "w" | "sw";

export type DragSession =
  | {
      readonly kind: "move";
      readonly startX: number;
      readonly startY: number;
      readonly origin: PipBounds;
    }
  | {
      readonly kind: "resize";
      readonly edge: ResizeEdge;
      readonly startX: number;
      readonly startY: number;
      readonly origin: PipBounds;
    };

export const KVM_PIP_STORAGE_KEY = "iris.kvm.pip.v1";
export const KVM_PIP_MARGIN_PX = 16;
export const KVM_PIP_HEADER_PX = 38;
export const KVM_PIP_ASPECT_RATIO = 16 / 9;
const MIN_WIDTH = 360;

const PipBoundsSchema = z.object({
  x: z.number(),
  y: z.number(),
  width: z.number(),
  height: z.number(),
});

export function heightForPipWidth(width: number): number {
  return Math.round(width / KVM_PIP_ASPECT_RATIO) + KVM_PIP_HEADER_PX;
}

function maxWidthForViewport(vw: number, vh: number): number {
  const maxByWidth = vw - KVM_PIP_MARGIN_PX * 2;
  const maxBodyH = Math.max(
    180,
    vh - KVM_PIP_MARGIN_PX * 2 - KVM_PIP_HEADER_PX,
  );
  const maxByHeight = Math.floor(maxBodyH * KVM_PIP_ASPECT_RATIO);
  return Math.max(MIN_WIDTH, Math.min(maxByWidth, maxByHeight));
}

export function defaultPipBounds(): PipBounds {
  const vw = globalThis.innerWidth || 1440;
  const vh = globalThis.innerHeight || 900;
  const maxW = maxWidthForViewport(vw, vh);
  const width = Math.min(
    maxW,
    Math.min(608, Math.max(MIN_WIDTH, Math.round(vw * 0.42))),
  );
  const height = heightForPipWidth(width);
  return {
    x: Math.max(KVM_PIP_MARGIN_PX, vw - width - KVM_PIP_MARGIN_PX),
    y: Math.max(KVM_PIP_MARGIN_PX, vh - height - KVM_PIP_MARGIN_PX),
    width,
    height,
  };
}

export function clampPipBounds(bounds: PipBounds): PipBounds {
  const vw = globalThis.innerWidth || 1440;
  const vh = globalThis.innerHeight || 900;
  const maxW = maxWidthForViewport(vw, vh);
  const width = Math.min(maxW, Math.max(MIN_WIDTH, Math.round(bounds.width)));
  const height = heightForPipWidth(width);
  const x = Math.min(
    Math.max(KVM_PIP_MARGIN_PX, vw - width - KVM_PIP_MARGIN_PX),
    Math.max(KVM_PIP_MARGIN_PX, Math.round(bounds.x)),
  );
  const y = Math.min(
    Math.max(KVM_PIP_MARGIN_PX, vh - 56),
    Math.max(KVM_PIP_MARGIN_PX, Math.round(bounds.y)),
  );
  return { x, y, width, height };
}

export function loadSavedPipBounds(): PipBounds {
  try {
    const raw = globalThis.localStorage.getItem(KVM_PIP_STORAGE_KEY);
    if (raw === null) return defaultPipBounds();
    const parsed = PipBoundsSchema.safeParse(JSON.parse(raw));
    if (!parsed.success) return defaultPipBounds();
    return clampPipBounds(parsed.data);
  } catch {
    return defaultPipBounds();
  }
}

function resizeWidthFromEdge(
  edge: ResizeEdge,
  origin: PipBounds,
  dx: number,
  dy: number,
): number {
  const originBodyH = Math.max(1, origin.height - KVM_PIP_HEADER_PX);
  if (edge === "e") return origin.width + dx;
  if (edge === "w") return origin.width - dx;
  if (edge === "s")
    return Math.round((originBodyH + dy) * KVM_PIP_ASPECT_RATIO);
  const widthFromY = Math.round((originBodyH + dy) * KVM_PIP_ASPECT_RATIO);
  const widthFromX = edge === "se" ? origin.width + dx : origin.width - dx;
  return Math.abs(dx) >= Math.abs(dy * KVM_PIP_ASPECT_RATIO)
    ? widthFromX
    : widthFromY;
}

export function computeNextPipBounds(
  drag: DragSession,
  clientX: number,
  clientY: number,
): PipBounds {
  const dx = clientX - drag.startX;
  const dy = clientY - drag.startY;
  if (drag.kind === "move") {
    return clampPipBounds({
      ...drag.origin,
      x: drag.origin.x + dx,
      y: drag.origin.y + dy,
    });
  }
  const vw = globalThis.innerWidth || 1440;
  const vh = globalThis.innerHeight || 900;
  const maxW = maxWidthForViewport(vw, vh);
  const rawW = resizeWidthFromEdge(drag.edge, drag.origin, dx, dy);
  const width = Math.min(maxW, Math.max(MIN_WIDTH, Math.round(rawW)));
  const height = heightForPipWidth(width);
  const x =
    drag.edge === "w" || drag.edge === "sw"
      ? drag.origin.x + (drag.origin.width - width)
      : drag.origin.x;
  return clampPipBounds({ x, y: drag.origin.y, width, height });
}

export function expandedPipBounds(): PipBounds {
  const vw = globalThis.innerWidth || 1440;
  const vh = globalThis.innerHeight || 900;
  const maxW = maxWidthForViewport(vw, vh);
  const width = Math.min(
    maxW,
    Math.min(1280, Math.max(MIN_WIDTH, Math.round(vw * 0.88))),
  );
  const height = heightForPipWidth(width);
  return clampPipBounds({
    x: Math.round((vw - width) / 2),
    y: Math.max(KVM_PIP_MARGIN_PX, Math.round((vh - height) / 2)),
    width,
    height,
  });
}
