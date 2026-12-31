import { createHash } from "node:crypto";
import { Context } from "@temporalio/activity";
import { withActivityHeartbeat } from "#activities/activity-heartbeat.ts";
import {
  stormMapPicturesEnabled,
  stormStatsIngestEnv,
} from "#config/storm-map-pictures.ts";
import {
  BLOCKS_PER_PIXEL,
  LiveMap,
  LiveMapUnavailable,
  snapToPixels,
  type Bounds,
  type Canvas,
  type Lod,
  type Town,
} from "./livemap.ts";
import { coverageOf, render, type Colour } from "./render.ts";
import {
  stormStatsPictures,
  type PictureStore,
  type StoredPicture,
} from "./stats-pictures.ts";

/** Raise this when the drawing changes, so every picture is drawn again. */
const DRAWING_VERSION = 1;

const VOID: Colour = [20, 24, 28];
const SKY: Colour = [150, 190, 225];
/** The worlds with a map from above, and what shows where nothing is drawn. */
const MAPS: readonly { readonly map: string; readonly background: Colour }[] = [
  { map: "frontier", background: VOID },
  { map: "world", background: VOID },
  { map: "map2", background: VOID },
  { map: "skylands", background: SKY },
  { map: "creative", background: VOID },
];

const WORLD_PICTURE_WIDTH = 1600;
/** A world is drawn from the coarsest tiles that still give this many pixels. */
const WORLD_MIN_PIXELS = 1200;
/** Room around a town, and the least ground a close-up shows. */
const TOWN_MARGIN = 1.25;
const TOWN_MIN_WIDTH = 300;
const TOWN_ASPECT = 2.6;
/** A town spread wider than this is drawn at five blocks per pixel. */
const TOWN_MAX_DETAILED_WIDTH = 2000;

/**
 * The least of a picture that must be drawn. A world fills about 0.78 of its
 * square, because the border is round, and a town fills all of it.
 */
const MIN_COVERAGE = 0.5;
/** A picture may lose this share of its drawn ground before it is suspect. */
const MAX_COVERAGE_LOSS = 0.1;

type Job = {
  readonly id: string;
  readonly kind: "world" | "town";
  readonly map: string;
  readonly name: string;
  readonly background: Colour;
  readonly bounds: Bounds;
  readonly lod: 1 | 2;
};

export type StormMapPicturesResult = {
  /** `stopped` means the server went away; what was already drawn is stored. */
  readonly status: "disabled" | "completed" | "stopped";
  readonly reason?: string;
  readonly drawn: number;
  readonly unchanged: number;
  /** Pictures left alone because the new one was missing too much ground. */
  readonly refused: readonly string[];
  readonly removed: number;
  readonly requests: number;
};

export type MapPicturesDependencies = {
  readonly enabled: () => Promise<boolean>;
  readonly store: PictureStore;
  readonly fetchFn: typeof fetch;
  readonly signal: AbortSignal;
  readonly now: () => Date;
  readonly pause: (milliseconds: number) => Promise<unknown>;
  readonly onRequest?: (path: string) => void;
};

export function worldJob(map: string, background: Colour, border: Bounds): Job {
  const lod =
    (border.maxX - border.minX) / BLOCKS_PER_PIXEL[2] >= WORLD_MIN_PIXELS
      ? 2
      : 1;
  return {
    id: `world-${map}`,
    kind: "world",
    map,
    name: map,
    background,
    bounds: snapToPixels(border, lod),
    lod,
  };
}

export function townJob(map: string, background: Colour, town: Town): Job {
  const { minX, minZ, maxX, maxZ } = town.bounds;
  const width = Math.max(
    TOWN_MIN_WIDTH,
    (maxX - minX) * TOWN_MARGIN,
    (maxZ - minZ) * TOWN_MARGIN * TOWN_ASPECT,
  );
  const height = width / TOWN_ASPECT;
  const centreX = (minX + maxX) / 2;
  const centreZ = (minZ + maxZ) / 2;
  const lod = width > TOWN_MAX_DETAILED_WIDTH ? 2 : 1;
  return {
    id: town.id,
    kind: "town",
    map,
    name: town.name,
    background,
    bounds: snapToPixels(
      {
        minX: centreX - width / 2,
        minZ: centreZ - height / 2,
        maxX: centreX + width / 2,
        maxZ: centreZ + height / 2,
      },
      lod,
    ),
    lod,
  };
}

/** Changes when the ground, the framing or the drawing code does. */
function digestOf(job: Job, overview: Canvas): string {
  return createHash("sha256")
    .update(JSON.stringify([DRAWING_VERSION, job]))
    .update(overview.rgba)
    .update(overview.heights)
    .digest("hex");
}

function sameBounds(a: Bounds, b: Bounds): boolean {
  return (
    a.minX === b.minX &&
    a.minZ === b.minZ &&
    a.maxX === b.maxX &&
    a.maxZ === b.maxZ
  );
}

/** Whether a new picture is missing ground that should be there. */
export function missesGround(
  bounds: Bounds,
  coverage: number,
  stored: Pick<StoredPicture, "bounds" | "coverage"> | undefined,
): boolean {
  if (coverage < MIN_COVERAGE) return true;
  return (
    stored !== undefined &&
    sameBounds(bounds, stored.bounds) &&
    coverage < stored.coverage * (1 - MAX_COVERAGE_LOSS)
  );
}

async function drawPicture(
  job: Job,
  stored: StoredPicture | undefined,
  liveMap: LiveMap,
  dependencies: MapPicturesDependencies,
): Promise<"unchanged" | "refused" | "drawn"> {
  // One tile at the next level covers 25 of these and averages every change in
  // them, so an unchanged place costs a few requests instead of dozens.
  const overviewLod: Lod = job.lod === 1 ? 2 : 3;
  const sourceDigest = digestOf(
    job,
    await liveMap.canvas(job.map, job.bounds, overviewLod),
  );
  if (stored?.sourceDigest === sourceDigest) return "unchanged";

  const canvas = await liveMap.canvas(job.map, job.bounds, job.lod);
  const coverage = coverageOf(canvas);
  if (missesGround(job.bounds, coverage, stored)) return "refused";
  const { width, height, webp } = await render(canvas, {
    blocksPerPixel: BLOCKS_PER_PIXEL[job.lod],
    background: job.background,
    maxWidth: WORLD_PICTURE_WIDTH,
    // A page enlarges a close-up several times, which would show every
    // compression mark.
    lossless: job.kind === "town",
  });
  await dependencies.store.put(
    {
      id: job.id,
      kind: job.kind,
      map: job.map,
      name: job.name,
      bounds: job.bounds,
      width,
      height,
      capturedAt: dependencies.now().toISOString(),
      sourceDigest,
      coverage,
    },
    webp,
  );
  return "drawn";
}

type Tally = {
  drawn: number;
  unchanged: number;
  removed: number;
  readonly refused: string[];
};
type Run = {
  readonly stored: ReadonlyMap<string, StoredPicture>;
  readonly liveMap: LiveMap;
  readonly tally: Tally;
};

/** Draws one world and its towns, and returns the towns' ids. */
async function drawMap(
  { map, background }: (typeof MAPS)[number],
  { stored, liveMap, tally }: Run,
  dependencies: MapPicturesDependencies,
): Promise<string[]> {
  const { border, towns } = await liveMap.markers(map);
  const jobs = [
    worldJob(map, background, border),
    ...towns.map((town) => townJob(map, background, town)),
  ];
  for (const job of jobs) {
    const outcome = await drawPicture(
      job,
      stored.get(job.id),
      liveMap,
      dependencies,
    );
    if (outcome === "refused") tally.refused.push(job.id);
    else tally[outcome]++;
  }
  liveMap.forgetTiles();
  return towns.map((town) => town.id);
}

/**
 * Draws every world and town whose ground changed since its stored picture.
 * Each picture is stored as soon as it is complete, so a run that stops early
 * keeps its progress and the next one skips it.
 */
export async function drawStormMapPictures(
  dependencies: MapPicturesDependencies,
): Promise<StormMapPicturesResult> {
  const tally: Tally = { drawn: 0, unchanged: 0, removed: 0, refused: [] };
  if (!(await dependencies.enabled()))
    return { status: "disabled", ...tally, requests: 0 };
  const pictures = await dependencies.store.list();
  const stored = new Map(pictures.map((picture) => [picture.id, picture]));
  const liveMap = new LiveMap(dependencies);
  const run: Run = { stored, liveMap, tally };
  const townIds = new Set<string>();
  try {
    for (const map of MAPS)
      for (const id of await drawMap(map, run, dependencies)) townIds.add(id);
  } catch (error) {
    if (!(error instanceof LiveMapUnavailable)) throw error;
    return {
      status: "stopped",
      reason: error.message,
      ...tally,
      requests: liveMap.requests,
    };
  }
  // No towns at all means the plugin has not drawn them yet, not that every
  // town was deleted.
  const deleted = pictures.filter(
    ({ id, kind }) => kind === "town" && townIds.size > 0 && !townIds.has(id),
  );
  for (const { id } of deleted) {
    await dependencies.store.remove(id);
    tally.removed++;
  }
  return { status: "completed", ...tally, requests: liveMap.requests };
}

export const stormMapPicturesActivities = {
  drawStormMapPictures(): Promise<StormMapPicturesResult> {
    const context = Context.current();
    return withActivityHeartbeat(
      context,
      ({ signal, onProgress }) =>
        drawStormMapPictures({
          enabled: () => stormMapPicturesEnabled(),
          store: stormStatsPictures({
            env: stormStatsIngestEnv(),
            fetchFn: fetch,
            signal,
          }),
          fetchFn: fetch,
          signal,
          now: () => new Date(),
          pause: (milliseconds) => context.sleep(milliseconds),
          onRequest: (path) => {
            onProgress({ stage: path });
          },
        }),
      { stage: "starting" },
    );
  },
};
export type StormMapPicturesActivities = typeof stormMapPicturesActivities;
