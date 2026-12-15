import type {
  CardinalDirection,
  EngineMapTile,
} from "#src/emulator/engine-observation.ts";
import type { ActionOutcomeV1 } from "./game-action-outcome.ts";
import type { GameObservationV2 } from "./game-observation.ts";

export type NavigationStopReason =
  | "target-reached"
  | "target-out-of-range"
  | "no-route"
  | "max-steps"
  | "map-changed"
  | "phase-changed"
  | "field-input-not-ready"
  | "settle-timeout";

export type NavigationOutcomeV1 = Readonly<{
  schemaVersion: 1;
  action: "navigate";
  status: "arrived" | "stopped";
  stopReason: NavigationStopReason;
  map: Readonly<{ group: number; number: number }> | null;
  target: Readonly<{ x: number; y: number }>;
  attemptsMade: number;
  stepsTaken: number;
  before: GameObservationV2;
  after: GameObservationV2;
}>;

type NavigationOptions = Readonly<{
  observe: () => GameObservationV2;
  readMapTile: (x: number, y: number) => EngineMapTile | null;
  moveOne: (direction: CardinalDirection) => Promise<ActionOutcomeV1>;
  target: Readonly<{ x: number; y: number }>;
  maxSteps: number;
  searchRadius: number;
}>;

const DIRECTIONS: readonly Readonly<{
  direction: CardinalDirection;
  dx: number;
  dy: number;
}>[] = [
  { direction: "north", dx: 0, dy: -1 },
  { direction: "south", dx: 0, dy: 1 },
  { direction: "west", dx: -1, dy: 0 },
  { direction: "east", dx: 1, dy: 0 },
];

function coordinateKey(x: number, y: number): string {
  return `${String(x)},${String(y)}`;
}

function nextCoordinate(
  x: number,
  y: number,
  direction: CardinalDirection,
): Readonly<{ x: number; y: number }> {
  const delta = DIRECTIONS.find(
    (candidate) => candidate.direction === direction,
  );
  if (delta === undefined) {
    throw new Error(`unknown cardinal direction: ${direction}`);
  }
  return { x: x + delta.dx, y: y + delta.dy };
}

function mapChanged(
  before: GameObservationV2,
  after: GameObservationV2,
): boolean {
  return (
    before.world !== null &&
    after.world !== null &&
    (before.world.mapGroup !== after.world.mapGroup ||
      before.world.mapNum !== after.world.mapNum)
  );
}

function movementReady(observation: GameObservationV2): boolean {
  return (
    observation.phase === "overworld" &&
    observation.world !== null &&
    observation.readiness.inputReady
  );
}

type PathStepSearch = {
  readMapTile: (x: number, y: number) => EngineMapTile | null;
  start: Readonly<{ x: number; y: number }>;
  target: Readonly<{ x: number; y: number }>;
  bounds: Readonly<{ minX: number; maxX: number; minY: number; maxY: number }>;
  blocked: ReadonlySet<string>;
};

function isTileTraversable(
  options: PathStepSearch,
  x: number,
  y: number,
  visited: ReadonlySet<string>,
): boolean {
  if (
    x < options.bounds.minX ||
    x > options.bounds.maxX ||
    y < options.bounds.minY ||
    y > options.bounds.maxY
  ) {
    return false;
  }
  const key = coordinateKey(x, y);
  if (visited.has(key) || options.blocked.has(key)) return false;
  return options.readMapTile(x, y)?.passable === true;
}

function findNextPathStep(options: PathStepSearch): CardinalDirection | null {
  const startKey = coordinateKey(options.start.x, options.start.y);
  const targetKey = coordinateKey(options.target.x, options.target.y);
  const queue: { x: number; y: number }[] = [
    { x: options.start.x, y: options.start.y },
  ];
  const firstStep = new Map<string, CardinalDirection>();
  const visited = new Set<string>([startKey]);
  let cursor = 0;

  while (cursor < queue.length) {
    const current = queue[cursor];
    cursor += 1;
    if (current === undefined) break;
    const currentKey = coordinateKey(current.x, current.y);
    for (const candidate of DIRECTIONS) {
      const x = current.x + candidate.dx;
      const y = current.y + candidate.dy;
      if (!isTileTraversable(options, x, y, visited)) continue;
      const key = coordinateKey(x, y);
      visited.add(key);
      const initial = firstStep.get(currentKey) ?? candidate.direction;
      firstStep.set(key, initial);
      if (key === targetKey) return initial;
      queue.push({ x, y });
    }
  }
  return null;
}

function navigationResult(options: {
  stopReason: NavigationStopReason;
  target: Readonly<{ x: number; y: number }>;
  attemptsMade: number;
  stepsTaken: number;
  before: GameObservationV2;
  after: GameObservationV2;
}): NavigationOutcomeV1 {
  return {
    schemaVersion: 1,
    action: "navigate",
    status: options.stopReason === "target-reached" ? "arrived" : "stopped",
    stopReason: options.stopReason,
    map:
      options.before.world === null
        ? null
        : {
            group: options.before.world.mapGroup,
            number: options.before.world.mapNum,
          },
    target: options.target,
    attemptsMade: options.attemptsMade,
    stepsTaken: options.stepsTaken,
    before: options.before,
    after: options.after,
  };
}

function navigationBudgetResult(options: {
  target: Readonly<{ x: number; y: number }>;
  attemptsMade: number;
  stepsTaken: number;
  before: GameObservationV2;
  after: GameObservationV2;
}): NavigationOutcomeV1 {
  const world = options.after.world;
  const reached =
    world !== null &&
    world.x === options.target.x &&
    world.y === options.target.y;
  return navigationResult({
    stopReason: reached ? "target-reached" : "max-steps",
    ...options,
  });
}

function preStepStopReason(
  before: GameObservationV2,
  current: GameObservationV2,
  target: Readonly<{ x: number; y: number }>,
): NavigationStopReason | null {
  if (current.phase !== "overworld") return "phase-changed";
  if (current.world === null || !movementReady(current)) {
    return "field-input-not-ready";
  }
  if (mapChanged(before, current)) return "map-changed";
  if (current.world.x === target.x && current.world.y === target.y) {
    return "target-reached";
  }
  return null;
}

function chooseNavigationStep(
  options: NavigationOptions,
  world: NonNullable<GameObservationV2["world"]>,
  bounds: PathStepSearch["bounds"],
  failedMovementTiles: ReadonlySet<string>,
): CardinalDirection | null {
  const currentlyOccupiedTiles = new Set<string>();
  for (const object of world.nearby) {
    currentlyOccupiedTiles.add(
      coordinateKey(world.x + object.dx, world.y + object.dy),
    );
  }
  const blocked = new Set([...failedMovementTiles, ...currentlyOccupiedTiles]);
  const direction = findNextPathStep({
    readMapTile: options.readMapTile,
    start: { x: world.x, y: world.y },
    target: options.target,
    bounds,
    blocked,
  });
  if (direction !== null || failedMovementTiles.size === 0) {
    return direction;
  }
  // A zero-movement press can be caused by an NPC that entered the tile
  // after the preceding observation. Revalidate learned failures once
  // against the current static map and object positions before declaring
  // no route. Retried presses still consume maxSteps, preserving the
  // navigation bound even when an unobserved blocker never moves.
  return findNextPathStep({
    readMapTile: options.readMapTile,
    start: { x: world.x, y: world.y },
    target: options.target,
    bounds,
    blocked: currentlyOccupiedTiles,
  });
}

export async function navigateGame(
  options: NavigationOptions,
): Promise<NavigationOutcomeV1> {
  const before = options.observe();
  const start = before.world;
  if (start === null || !movementReady(before)) {
    return navigationResult({
      stopReason: "field-input-not-ready",
      target: options.target,
      attemptsMade: 0,
      stepsTaken: 0,
      before,
      after: before,
    });
  }
  if (
    Math.abs(options.target.x - start.x) > options.searchRadius ||
    Math.abs(options.target.y - start.y) > options.searchRadius
  ) {
    return navigationResult({
      stopReason: "target-out-of-range",
      target: options.target,
      attemptsMade: 0,
      stepsTaken: 0,
      before,
      after: before,
    });
  }

  const bounds = {
    minX: start.x - options.searchRadius,
    maxX: start.x + options.searchRadius,
    minY: start.y - options.searchRadius,
    maxY: start.y + options.searchRadius,
  };
  const failedMovementTiles = new Set<string>();
  let attemptsMade = 0;
  let stepsTaken = 0;
  let after = before;

  while (attemptsMade < options.maxSteps) {
    const current = options.observe();
    after = current;
    const stopReason = preStepStopReason(before, current, options.target);
    if (stopReason !== null || current.world === null) {
      return navigationResult({
        stopReason: stopReason ?? "field-input-not-ready",
        target: options.target,
        attemptsMade,
        stepsTaken,
        before,
        after,
      });
    }
    const direction = chooseNavigationStep(
      options,
      current.world,
      bounds,
      failedMovementTiles,
    );
    if (direction === null) {
      return navigationResult({
        stopReason: "no-route",
        target: options.target,
        attemptsMade,
        stepsTaken,
        before,
        after,
      });
    }
    const intended = nextCoordinate(
      current.world.x,
      current.world.y,
      direction,
    );
    attemptsMade += 1;
    const step = await options.moveOne(direction);
    after = step.after;
    if (
      step.stopReason === "map-changed" ||
      step.stopReason === "phase-changed" ||
      step.stopReason === "settle-timeout"
    ) {
      return navigationResult({
        stopReason: step.stopReason,
        target: options.target,
        attemptsMade,
        stepsTaken,
        before,
        after,
      });
    }
    if (step.tilesMoved === 0) {
      failedMovementTiles.add(coordinateKey(intended.x, intended.y));
      continue;
    }
    stepsTaken += step.tilesMoved;
  }
  return navigationBudgetResult({
    target: options.target,
    attemptsMade,
    stepsTaken,
    before,
    after,
  });
}
