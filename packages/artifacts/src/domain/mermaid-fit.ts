/** The most a diagram is enlarged past its natural size to fill a wide frame. */
export const MAX_SCALE = 3;

/**
 * The scale a Mermaid diagram is drawn at inside its frame: its natural width
 * scaled to fill the frame's width (up to `MAX_SCALE`, and down as far as
 * needed), but not taller than the frame unless it already is at its natural
 * size, so a tall diagram scrolls rather than shrinking to a sliver.
 */
export function fitScale(
  natural: { width: number; height: number },
  room: { width: number; height: number },
): number {
  const byWidth = room.width / natural.width;
  const byHeight = room.height / natural.height;
  return Math.max(Math.min(MAX_SCALE, byWidth, byHeight), Math.min(1, byWidth));
}
