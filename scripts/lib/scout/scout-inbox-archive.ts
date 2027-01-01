import { z } from "zod";
import {
  CATALOG_CORE,
  type CatalogCore,
  firstPartyOwner,
} from "@shepherdjerred/ops-model/delivery-catalog/core.ts";
import {
  SCOUT_SUPPORT_INBOX_ARCHIVES,
  SCOUT_SUPPORT_INBOX_EPOCH,
} from "@shepherdjerred/ops-model/static-release-targets.ts";
import { run, runAllowExit } from "../run.ts";

export function scoutArchivePublicationBucket(
  bucket: string,
  catalog: CatalogCore = CATALOG_CORE,
): string {
  const component = SCOUT_SUPPORT_INBOX_ARCHIVES[bucket];
  if (component === undefined)
    throw new Error(`Unknown Scout site bucket: ${bucket}`);
  const owner = firstPartyOwner(component, catalog);
  if (owner === undefined) return bucket;
  if (owner.id !== "scout-for-lol" || owner.lifecycle !== "active")
    throw new Error(`${component} must belong to the active Scout service`);
  return component.slice("archive:".length);
}

const SCOUT_INBOX_MARKER =
  "packages/scout-for-lol/packages/backend/src/database/support-inbox-schema.json";
const CommitRevision = z.string().regex(/^[0-9a-f]{40}$/u);
const ScoutInboxMarkerSchema = z.strictObject({
  epoch: z.literal(SCOUT_SUPPORT_INBOX_EPOCH),
});

async function readScoutInboxMarker(sourceRevision: string): Promise<string> {
  const options = { capture: true, echoCapturedStdout: false };
  const present = await runAllowExit(
    ["git", "rev-parse", "--quiet", "--verify", `${sourceRevision}^{commit}`],
    options,
  );
  if (present.exitCode !== 0)
    await run([
      "git",
      "fetch",
      "--no-tags",
      "--depth=1",
      "origin",
      sourceRevision,
    ]);
  const { stdout } = await run(
    ["git", "show", `${sourceRevision}:${SCOUT_INBOX_MARKER}`],
    options,
  );
  return stdout;
}

type QualifiedBackendSource =
  | { provenance: "current-build"; sourceRevision: string }
  | { provenance: "qualified-artifact"; artifact: { sourceRevision: string } };

export async function requireScoutArchiveBackendEpoch(
  image: QualifiedBackendSource,
  readMarker = readScoutInboxMarker,
): Promise<void> {
  const sourceRevision =
    image.provenance === "current-build"
      ? image.sourceRevision
      : image.artifact.sourceRevision;
  ScoutInboxMarkerSchema.parse(
    JSON.parse(await readMarker(CommitRevision.parse(sourceRevision))),
  );
}
