import { z } from "zod";
import {
  IngestBatchSchema,
  type IngestBatch,
} from "@shepherdjerred/storm-stats/shared/ingest-events.ts";

const PARTS = {
  serverSnapshot: ["onlinePlayers", "towns", "health", "economy"],
  domainSnapshots: [
    "shopMarket",
    "creativePlots",
    "stargateNetworks",
    "rwfBots",
    "rwfMaps",
    "seasonal",
  ],
} as const;

/** The parts of a batch that are stored or refused on their own. */
export const SNAPSHOT_SECTIONS = [
  "playerSnapshots",
  "serverSnapshot",
  ...PARTS.serverSnapshot,
  "domainSnapshots",
  ...PARTS.domainSnapshots,
] as const;
type SnapshotSection = (typeof SNAPSHOT_SECTIONS)[number];

export type RefusedSection = {
  readonly section: SnapshotSection;
  readonly reason: string;
};

type ParsedBatch =
  | {
      readonly success: true;
      readonly batch: IngestBatch;
      readonly refused: readonly RefusedSection[];
    }
  | { readonly success: false; readonly issues: readonly z.core.$ZodIssue[] };

const BatchSchema = z.looseObject({
  playerSnapshots: z.unknown(),
  serverSnapshot: z.unknown(),
  domainSnapshots: z.unknown(),
});
const SnapshotSchema = z.record(z.string(), z.unknown());

/** The smallest part an issue is about, or null if it isn't in a snapshot. */
function refusedPart(
  issue: z.core.$ZodIssue,
): { readonly path: string; readonly section: SnapshotSection } | null {
  const [root, part] = issue.path;
  if (root === "playerSnapshots") {
    const path = typeof part === "number" ? `${root}.${String(part)}` : root;
    return { path, section: root };
  }
  if (root !== "serverSnapshot" && root !== "domainSnapshots") return null;
  const section = PARTS[root].find((name) => name === part);
  return section === undefined
    ? { path: root, section: root }
    : { path: `${root}.${section}`, section };
}

function withoutParts(raw: unknown, paths: ReadonlySet<string>): unknown {
  const batch = BatchSchema.parse(raw);
  const players = paths.has("playerSnapshots")
    ? []
    : z
        .array(z.unknown())
        .parse(batch.playerSnapshots)
        .filter((_, index) => !paths.has(`playerSnapshots.${String(index)}`));
  const snapshot = (root: keyof typeof PARTS): unknown => {
    if (paths.has(root)) return null;
    const refused = PARTS[root].filter((name) => paths.has(`${root}.${name}`));
    if (refused.length === 0) return batch[root];
    return {
      ...SnapshotSchema.parse(batch[root]),
      ...Object.fromEntries(refused.map((name) => [name, null])),
    };
  };
  return {
    ...batch,
    playerSnapshots: players,
    serverSnapshot: snapshot("serverSnapshot"),
    domainSnapshots: snapshot("domainSnapshots"),
  };
}

/**
 * Checks each snapshot section of a batch on its own, so an invalid one can't
 * hold back the events or the other sections. The exporter sends a refused
 * batch again and again, and drops its oldest events when its queue is full.
 */
export function parseBatchSections(raw: unknown): ParsedBatch {
  const refused: RefusedSection[] = [];
  let candidate = raw;
  // Zod runs some checks only once the rest is valid, so look again.
  for (;;) {
    const parsed = IngestBatchSchema.safeParse(candidate);
    if (parsed.success) {
      logRefused(refused);
      return { success: true, batch: parsed.data, refused };
    }
    const found = new Map<string, RefusedSection>();
    for (const issue of parsed.error.issues) {
      const part = refusedPart(issue);
      if (part === null) return { success: false, issues: parsed.error.issues };
      if (found.has(part.path)) continue;
      found.set(part.path, {
        section: part.section,
        reason: `${issue.path.join(".")}: ${issue.message}`,
      });
    }
    candidate = withoutParts(candidate, new Set(found.keys()));
    refused.push(...found.values());
  }
}

/** The log has paths and messages only: values may carry player data. */
function logRefused(refused: readonly RefusedSection[]): void {
  for (const { section, reason } of refused) {
    console.warn(
      JSON.stringify({
        msg: "storm-stats ingest section refused",
        section,
        reason,
      }),
    );
  }
}
