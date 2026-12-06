/** Keep the tray adjacent to the territory and clear of the controls around the board. */
export function placeCargoTray(
  anchor: HTMLElement,
  x: number,
  y: number,
  radius: number,
): void {
  const tray = anchor.querySelector<HTMLElement>(".territory-detail");
  const board = anchor.parentElement;
  if (!tray || !board) return;
  const bounds = board.getBoundingClientRect();
  const shell = board.closest(".game-shell");
  const camera = board.parentElement
    ?.querySelector("[data-board-camera-controls]")
    ?.getBoundingClientRect();
  const panels = Array.from(
    shell?.querySelectorAll(
      ".mat-dock, .board-turn-corner, .turn-recaps, .territory-staged",
    ) ?? [],
    (panel) => panel.getBoundingClientRect(),
  );
  const availableHeight =
    bounds.height -
    Math.max(0, (camera?.bottom ?? bounds.top) - bounds.top) -
    8;
  tray.style.maxHeight = `${String(Math.max(1, Math.floor(availableHeight)))}px`;
  const w = tray.offsetWidth,
    h = tray.offsetHeight;
  const dx = Math.min(radius, 55),
    dy = Math.min(radius, 44);
  const positions = [
    [x - w / 2, y + dy],
    [x - w / 2, y - h - dy],
    [x + dx, y - h / 2],
    [x - w - dx, y - h / 2],
  ] as const;
  let best = { x: 0, y: 0, penalty: Infinity };
  for (const [cx, cy] of positions) {
    const left = Math.max(4, Math.min(bounds.width - w - 4, cx));
    const screenLeft = bounds.left + left;
    const minTop =
      camera && screenLeft < camera.right && screenLeft + w > camera.left
        ? Math.max(4, camera.bottom - bounds.top + 4)
        : 4;
    const top = Math.max(minTop, Math.min(bounds.height - h - 4, cy));
    const screenTop = bounds.top + top;
    const overlap = panels.reduce(
      (sum, panel) =>
        sum +
        Math.max(
          0,
          Math.min(screenLeft + w, panel.right) -
            Math.max(screenLeft, panel.left),
        ) *
          Math.max(
            0,
            Math.min(screenTop + h, panel.bottom) -
              Math.max(screenTop, panel.top),
          ),
      0,
    );
    const penalty = overlap + Math.abs(cx - left) + Math.abs(cy - top);
    if (penalty < best.penalty) best = { x: left, y: top, penalty };
    if (penalty === 0) break;
  }
  tray.style.left = `${String(Math.round(best.x - x))}px`;
  tray.style.top = `${String(Math.round(best.y - y))}px`;
  tray.style.transform = "none";
}
