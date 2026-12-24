/**
 * Refreshes the recorded dates after a pin changes. This is the only part that
 * reads the network, and it runs on a developer's machine, never in CI.
 */

import { z } from "zod";

import {
  adoptedYoung,
  oldEnoughAt,
  type PinRecord,
  type Pins,
  type Records,
} from "./judge.ts";

export type Release = Pick<PinRecord, "released" | "source">;
/** A version's publication date, or undefined when upstream states none. */
export type ReleaseLookup = (
  tool: string,
  version: string,
) => Promise<Release | undefined>;

/** When the changed pins are adopted, and which tools were chosen by name. */
export type Adoption = Readonly<{
  now: Date;
  targeted?: ReadonlySet<string>;
}>;

const RemoteVersionsSchema = z.array(
  z.looseObject({
    version: z.string(),
    created_at: z.string().optional(),
    release_url: z.string().optional(),
  }),
);

/** Reads one version's date from `mise ls-remote <tool> --json` output. */
export function releaseFrom(
  output: string,
  tool: string,
  version: string,
): Release | undefined {
  const release = RemoteVersionsSchema.parse(JSON.parse(output)).find(
    (candidate) => candidate.version === version,
  );
  if (release?.created_at === undefined) return undefined;
  // Some backends omit the zone; their times are UTC.
  const zoned = /(?:Z|[+-]\d{2}:\d{2})$/u.test(release.created_at)
    ? release.created_at
    : `${release.created_at}Z`;
  return {
    released: new Date(zoned).toISOString(),
    source: release.release_url ?? `mise ls-remote ${tool} --json`,
  };
}

/** A record whose release has turned 30 days old since it was adopted. */
function readopted(record: PinRecord, now: Date): PinRecord {
  if (!adoptedYoung(record) || now < oldEnoughAt(record.released))
    return record;
  const { version, released, source } = record;
  return { version, released, adopted: now.toISOString(), source };
}

/**
 * Records for exactly the current pins. An unchanged pin keeps its record, a
 * changed one is looked up and adopted now, and a tool with no published date
 * is returned in `unknown` with no record, so the check keeps failing. A young
 * release of a tool in `targeted` is recorded as a targeted update.
 */
export async function updateRecords(
  pins: Pins,
  records: Records,
  { now, targeted = new Set() }: Adoption,
  lookup: ReleaseLookup,
): Promise<{ records: Records; unknown: string[] }> {
  const unpinned = [...targeted].filter((tool) => !(tool in pins));
  if (unpinned.length > 0) {
    throw new Error(`not pinned, so not updated: ${unpinned.join(", ")}`);
  }
  const mark = (tool: string, record: PinRecord): PinRecord =>
    targeted.has(tool) && adoptedYoung(record)
      ? { ...record, exception: { kind: "targeted" } }
      : record;
  const updated: Record<string, PinRecord> = {};
  const unknown: string[] = [];
  for (const [tool, version] of Object.entries(pins)) {
    const current = records[tool];
    if (current?.version === version) {
      updated[tool] = mark(tool, readopted(current, now));
      continue;
    }
    const release = await lookup(tool, version);
    if (release === undefined) {
      unknown.push(`${tool}@${version}`);
      continue;
    }
    updated[tool] = mark(tool, {
      version,
      released: release.released,
      adopted: now.toISOString(),
      source: release.source,
    });
  }
  return { records: updated, unknown };
}
