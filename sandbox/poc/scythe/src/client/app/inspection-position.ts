type Box = Pick<DOMRect, "left" | "right" | "top" | "bottom">;
export type InspectionPoint = Readonly<{ x: number; y: number }>;
const edge = 6;
const cursorGap = 18;
const clamp = (value: number, max: number) =>
  Math.max(edge, Math.min(value, max - edge));

export function cursorAxisPosition(
  cursor: number,
  size: number,
  viewport: number,
): number {
  const after = viewport - edge - cursor;
  const before = cursor - edge;
  const forward = after >= size + cursorGap || after >= before;
  return clamp(
    forward ? cursor + cursorGap : cursor - cursorGap - size,
    viewport - size,
  );
}

function overlap(
  point: { left: number; top: number },
  width: number,
  height: number,
  box: Box,
): number {
  return (
    Math.max(
      0,
      Math.min(point.left + width, box.right) - Math.max(point.left, box.left),
    ) *
    Math.max(
      0,
      Math.min(point.top + height, box.bottom) - Math.max(point.top, box.top),
    )
  );
}

/** Keep a child next to its parent. At an edge, prefer a side that leaves all ancestors exposed. */
export function positionInspection(
  anchor: Element | null,
  panel: HTMLElement,
  cursor?: InspectionPoint,
): void {
  const { offsetWidth: w, offsetHeight: h } = panel;
  if (cursor) {
    panel.style.left =
      String(cursorAxisPosition(cursor.x, w, globalThis.innerWidth)) + "px";
    panel.style.top =
      String(cursorAxisPosition(cursor.y, h, globalThis.innerHeight)) + "px";
    return;
  }
  const rect = anchor?.getBoundingClientRect() ?? {
    left: 16,
    top: 72,
    right: 16,
    bottom: 72,
  };
  const parent = anchor?.closest<HTMLElement>("[data-inspection-chain]");
  const host = parent?.getBoundingClientRect() ?? rect;
  const bounds = parent
    ? [...document.querySelectorAll<HTMLElement>("[data-inspection-chain]")]
        .filter(
          (p) =>
            p.dataset["inspectionChain"] ===
              parent.dataset["inspectionChain"] &&
            Number(p.dataset["depth"]) <= Number(parent.dataset["depth"]),
        )
        .map((p) => p.getBoundingClientRect())
    : [rect];
  const alignedY = clamp(
    (rect.top + rect.bottom - h) / 2,
    globalThis.innerHeight - h,
  );
  const alignedX = clamp(rect.left, globalThis.innerWidth - w);
  const sides = [
    { left: host.right + 1, top: alignedY },
    { left: host.left - w - 1, top: alignedY },
  ];
  const ends = [
    { left: alignedX, top: host.bottom + 1 },
    { left: alignedX, top: host.top - h - 1 },
  ];
  const choices = parent ? [...sides, ...ends] : [...ends, ...sides];
  const placed = choices
    .map((point, index) => {
      const left = clamp(point.left, globalThis.innerWidth - w),
        top = clamp(point.top, globalThis.innerHeight - h);
      const collision = bounds.reduce(
        (area, box) => area + overlap({ left, top }, w, h, box),
        0,
      );
      const distance = Math.abs(point.left - left) + Math.abs(point.top - top);
      return { left, top, score: collision * 10 + distance + index / 10 };
    })
    .sort((a, b) => a.score - b.score)[0];
  if (!placed) return;
  panel.style.left = String(placed.left) + "px";
  panel.style.top = String(placed.top) + "px";
}
