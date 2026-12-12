/** Horizontal camera shift, in CSS pixels, that keeps a framed tile clear of the player mat. */
export function frameClearance(board: HTMLElement): number {
  const shell = board.closest(".game-shell");
  if (!shell) return 0;
  const viewport = board.getBoundingClientRect();
  const centerY = viewport.top + viewport.height / 2;
  const coversCenter = (bounds: DOMRect) =>
    bounds.bottom > centerY && bounds.top <= centerY + viewport.height / 6;
  const mat = shell.querySelector(".mat-dock")?.getBoundingClientRect();
  const left =
    mat && coversCenter(mat) && mat.right < viewport.right
      ? Math.max(viewport.left, mat.right)
      : viewport.left;
  let right = viewport.right;
  for (const panel of shell.querySelectorAll(
    ".turn-recaps,.board-turn-corner",
  )) {
    const bounds = panel.getBoundingClientRect();
    if (coversCenter(bounds) && bounds.left > left)
      right = Math.min(right, bounds.left);
  }
  return (left - viewport.left - (viewport.right - right)) / 2;
}
