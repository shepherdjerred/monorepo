import type { CardinalDirection } from "#src/emulator/engine-observation.ts";

export type GridPoint = Readonly<{ x: number; y: number }>;

export const CARDINAL_DIRECTIONS: readonly Readonly<{
  direction: CardinalDirection;
  dx: number;
  dy: number;
}>[] = [
  { direction: "north", dx: 0, dy: -1 },
  { direction: "south", dx: 0, dy: 1 },
  { direction: "west", dx: -1, dy: 0 },
  { direction: "east", dx: 1, dy: 0 },
];

export function coordinateKey(x: number, y: number): string {
  return `${String(x)},${String(y)}`;
}

export function directionDelta(
  direction: CardinalDirection,
): Readonly<{ dx: number; dy: number }> {
  const value = CARDINAL_DIRECTIONS.find(
    (candidate) => candidate.direction === direction,
  );
  if (value === undefined) {
    throw new RangeError(`unknown cardinal direction: ${direction}`);
  }
  return value;
}

export function nextCoordinate(
  x: number,
  y: number,
  direction: CardinalDirection,
): GridPoint {
  const movement = directionDelta(direction);
  return { x: x + movement.dx, y: y + movement.dy };
}

export function bfsFirstStep<TGoal>(options: {
  readonly start: GridPoint;
  readonly isTraversable: (
    current: GridPoint,
    next: GridPoint,
    visited: ReadonlySet<string>,
  ) => boolean;
  readonly matchGoal: (key: string) => TGoal | undefined;
}): Readonly<{ direction: CardinalDirection; goal: TGoal }> | null {
  const startKey = coordinateKey(options.start.x, options.start.y);
  const queue: GridPoint[] = [{ x: options.start.x, y: options.start.y }];
  const firstStep = new Map<string, CardinalDirection>();
  const visited = new Set<string>([startKey]);
  let cursor = 0;

  while (cursor < queue.length) {
    const current = queue[cursor];
    cursor += 1;
    if (current === undefined) break;
    const currentKey = coordinateKey(current.x, current.y);
    for (const candidate of CARDINAL_DIRECTIONS) {
      const next = {
        x: current.x + candidate.dx,
        y: current.y + candidate.dy,
      };
      if (!options.isTraversable(current, next, visited)) continue;
      const key = coordinateKey(next.x, next.y);
      visited.add(key);
      const initial = firstStep.get(currentKey) ?? candidate.direction;
      firstStep.set(key, initial);
      const goal = options.matchGoal(key);
      if (goal !== undefined) {
        return { direction: initial, goal };
      }
      queue.push(next);
    }
  }
  return null;
}
