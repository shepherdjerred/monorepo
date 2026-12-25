import type { CDPSession, Page } from "patchright-core";
import { z } from "zod";
import { BrowserOperationError, type ElementAddress } from "#core/types.ts";
import { approachPoint, pointerPause } from "#engine/humanize.ts";
import { callOnElement, type FrameSummary, readFrames } from "./cdp.ts";
import { DESCRIBE_POINTER_TARGET, HIT_TEST } from "./page-functions.ts";

type Point = { readonly x: number; readonly y: number };

const PointerTargetSchema = z.union([
  z.object({ element: z.literal(false) }),
  z.object({
    element: z.literal(true),
    connected: z.boolean(),
    width: z.number(),
    height: z.number(),
    shown: z.boolean(),
    pointerEvents: z.string(),
  }),
]);

const HitSchema = z.union([
  z.object({ onScreen: z.literal(false) }),
  z.object({
    onScreen: z.literal(true),
    reached: z.boolean(),
    top: z.string(),
  }),
]);

function refused(
  kind: string,
  code: string,
  reason: string,
): BrowserOperationError {
  return new BrowserOperationError({
    code,
    status: 422,
    message: `action ${kind}: ${reason}`,
    retryable: true,
    dispatched: false,
  });
}

function mean(values: readonly number[]): number {
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function centre(quad: readonly number[]): Point {
  const xs = quad.filter((_, index) => index % 2 === 0);
  const ys = quad.filter((_, index) => index % 2 === 1);
  return { x: mean(xs), y: mean(ys) };
}

function area(quad: readonly number[]): number {
  const [x1 = 0, y1 = 0, x2 = 0, y2 = 0] = quad;
  const [x4 = 0, y4 = 0] = quad.slice(6);
  return Math.abs((x2 - x1) * (y4 - y1) - (x4 - x1) * (y2 - y1));
}

/** The middle of the first box the element paints, in page viewport pixels. */
async function elementCentre(
  cdp: CDPSession,
  kind: string,
  element: ElementAddress,
): Promise<Point> {
  let quads: number[][] = [];
  try {
    ({ quads } = await cdp.send("DOM.getContentQuads", {
      backendNodeId: element.backendNodeId,
    }));
  } catch {
    // Chrome answers with an error when the element has no box at all.
  }
  const quad = quads.find((item) => area(item) > 0.99);
  if (quad === undefined) {
    throw refused(kind, "element_hidden", "element is hidden: no box");
  }
  return centre(quad);
}

async function frameOrigin(
  cdp: CDPSession,
  owner: ElementAddress,
): Promise<Point> {
  const { model } = await cdp.send("DOM.getBoxModel", {
    backendNodeId: owner.backendNodeId,
  });
  const [x = 0, y = 0] = model.content;
  return { x, y };
}

/**
 * Checks that a pointer at `point` reaches the element: first inside its own
 * frame, then that each iframe around it is itself on top there.
 */
async function assertReached(
  cdp: CDPSession,
  options: {
    readonly kind: string;
    readonly element: ElementAddress;
    readonly point: Point;
    readonly frames: readonly FrameSummary[];
  },
): Promise<void> {
  const { kind, point, frames } = options;
  const ownerOf = (frameId: string) =>
    frames.find((frame) => frame.frameId === frameId)?.owner ?? null;
  for (
    let current: ElementAddress | null = options.element;
    current !== null;
    current = ownerOf(current.frameId)
  ) {
    const owner = ownerOf(current.frameId);
    const origin =
      owner === null ? { x: 0, y: 0 } : await frameOrigin(cdp, owner);
    const hit = HitSchema.parse(
      await callOnElement(cdp, current, HIT_TEST, {
        args: [point.x - origin.x, point.y - origin.y],
      }),
    );
    if (!hit.onScreen) {
      throw refused(
        kind,
        "element_offscreen",
        `element center is outside viewport: x=${point.x.toFixed(2)} y=${point.y.toFixed(2)}`,
      );
    }
    if (!hit.reached) {
      throw refused(
        kind,
        "element_occluded",
        `element is occluded: top=${hit.top}`,
      );
    }
  }
}

async function pointerPoint(
  cdp: CDPSession,
  kind: string,
  element: ElementAddress,
): Promise<Point> {
  const target = PointerTargetSchema.parse(
    await callOnElement(cdp, element, DESCRIBE_POINTER_TARGET),
  );
  if (!target.element) {
    throw refused(
      kind,
      "not_an_element",
      "the target is text; use the element that contains it",
    );
  }
  if (!target.connected || !target.shown || target.width * target.height <= 0) {
    throw refused(
      kind,
      "element_hidden",
      `element is hidden: width=${target.width.toFixed(2)} height=${target.height.toFixed(2)}`,
    );
  }
  if (target.pointerEvents === "none") {
    throw refused(
      kind,
      "pointer_blocked",
      "element is blocked from pointer interaction: pointer-events=none",
    );
  }
  await cdp.send("DOM.scrollIntoViewIfNeeded", {
    backendNodeId: element.backendNodeId,
  });
  const point = await elementCentre(cdp, kind, element);
  await assertReached(cdp, {
    kind,
    element,
    point,
    frames: await readFrames(cdp),
  });
  return point;
}

/**
 * Moves the pointer onto the element and checks again that it is still on top,
 * because hovering can open a menu over it. Nothing is pressed.
 */
export async function moveOnto(
  cdp: CDPSession,
  options: {
    readonly page: Page;
    readonly kind: string;
    readonly element: ElementAddress;
    readonly humanize: boolean;
  },
): Promise<Point> {
  const { page, kind, element } = options;
  const point = await pointerPoint(cdp, kind, element);
  await (options.humanize
    ? approachPoint(page, point)
    : page.mouse.move(point.x, point.y));
  return point;
}

export async function clickElement(
  cdp: CDPSession,
  options: {
    readonly page: Page;
    readonly element: ElementAddress;
    readonly humanize: boolean;
    readonly onDispatch: () => void;
  },
): Promise<void> {
  const { page, element } = options;
  await moveOnto(cdp, { ...options, kind: "click" });
  // The page has now seen the pointer; look again before pressing.
  const point = await pointerPoint(cdp, "click", element);
  await page.mouse.move(point.x, point.y);
  options.onDispatch();
  await page.mouse.down();
  if (options.humanize) await pointerPause();
  await page.mouse.up();
}
