import { writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { z } from "zod";
import { STATIC_SITE_DESTINATIONS } from "@shepherdjerred/ops-model/static-release-targets.ts";
import storage from "#delivery-storage-policy";
import {
  InventorySchema,
  RecordsSchema,
  recoveryInputs,
  recoveryInventory,
} from "./site-recovery.ts";

// The versions endpoint caps results and can omit older eligible rollbacks.
// Read all original producers and set memberships in one read-only snapshot.
const query = `
WITH artifacts AS (
  SELECT split_part(a.uri, 's3://${storage.archiveBucket}/', 2) AS key,
    a.component, a.digest, a.version, b."sourceRevision",
    a.requires->>'image:scout-for-lol' AS "backendDigest",
    (a.store = '${storage.archiveBucket}' AND a.kind = 'archive'
      AND a.origin->>'kind' = 'first-party') AS "siteArchive",
    array_remove(array_agg(v."revisionId"), NULL) AS revisions
  FROM "Artifact" a JOIN "Build" b ON b.id = a."buildId"
  LEFT JOIN "VersionSetEntry" v ON v."artifactId" = a.id
  WHERE a.uri LIKE 's3://${storage.archiveBucket}/sites/%'
  GROUP BY a.id, b."sourceRevision"
), selections AS (
  SELECT e.id AS environment, e."acceptedVersionSetRevisionId" AS accepted,
    array_remove(ARRAY[e."desiredVersionSetRevisionId", e."observedVersionSetRevisionId"], NULL) AS required
  FROM "Environment" e
  WHERE EXISTS (
    SELECT 1 FROM "VersionSetEntry" v JOIN "Artifact" a ON a.id = v."artifactId"
    WHERE v."revisionId" = e."acceptedVersionSetRevisionId"
      AND a.uri LIKE 's3://${storage.archiveBucket}/sites/%'
  )
)
SELECT json_build_object('artifacts', (SELECT json_agg(artifacts) FROM artifacts),
  'selections', (SELECT json_agg(selections) FROM selections));
`;

async function read(args: [string, ...string[]], input = "") {
  const child = Bun.spawn(args, {
    stdin: Buffer.from(input),
    stdout: "pipe",
    stderr: "ignore",
    windowsHide: true,
  });
  const result = await new Response(child.stdout).text();
  if ((await child.exited) !== 0) throw new Error(`${args[0]} read failed`);
  return result;
}

async function readJson<T>(
  schema: z.ZodType<T>,
  args: [string, ...string[]],
  input = "",
): Promise<T> {
  return schema.parse(JSON.parse(await read(args, input)));
}

const CandidatesSchema = z.object({
  candidates: z.array(
    z.object({
      eligible: z.boolean(),
      selection: z.object({ versionSetRevisionId: z.string() }),
    }),
  ),
});

async function verifySource(
  covered: ReturnType<typeof recoveryInventory>["covered"],
) {
  const history = await read(["git", "rev-list", "origin/main"]);
  const reachable = new Set(history.split("\n"));
  const revisions = new Set<string>();
  const inputs = new Set<string>();
  for (const { site, sources } of covered) {
    for (const { sourceRevision } of sources) {
      if (!reachable.has(sourceRevision)) {
        throw new Error(
          `${site} source ${sourceRevision} is absent from origin/main`,
        );
      }
      revisions.add(sourceRevision);
      for (const path of recoveryInputs(site))
        inputs.add(`${sourceRevision}:${path}`);
    }
  }
  const paths = [...inputs];
  const types = await read(
    ["git", "cat-file", "--batch-check=%(objecttype)"],
    `${paths.join("\n")}\n`,
  );
  const results = types.trim().split("\n");
  const missing = paths.find((_, index) => results[index] !== "blob");
  if (missing !== undefined) throw new Error(`Missing build input ${missing}`);
  return revisions.size;
}

async function main() {
  const { values } = parseArgs({
    args: Bun.argv.slice(2),
    options: {
      manifest: { type: "string" },
    },
  });
  const { flag } = await readJson(
    z.object({
      flag: z.object({ value: z.coerce.number().int().min(14) }),
    }),
    [
      "toolkit",
      "flags",
      "get",
      "delivery/prod",
      "delivery-rollback-window-days",
      "--json",
    ],
  );
  const records = await readJson(
    RecordsSchema,
    [
      "kubectl",
      "exec",
      "-n",
      "delivery",
      "-i",
      "delivery-postgresql-0",
      "-c",
      "postgres",
      "--",
      "su",
      "postgres",
      "-c",
      "PGOPTIONS='-c default_transaction_read_only=on -c statement_timeout=20000' psql -X -Aqt -v ON_ERROR_STOP=1 -U postgres -d delivery_db -f -",
    ],
    query,
  );
  const rollbacks = new Map<string, string[]>();
  for (const { environment } of records.selections) {
    const { candidates } = await readJson(CandidatesSchema, [
      "toolkit",
      "deploy",
      "candidates",
      environment,
      "--json",
    ]);
    rollbacks.set(
      environment,
      candidates
        .filter((row) => row.eligible)
        .map((row) => row.selection.versionSetRevisionId),
    );
  }
  const objects = await readJson(InventorySchema, [
    "aws",
    "--profile",
    "seaweedfs",
    "--no-cli-pager",
    "--output",
    "json",
    "s3api",
    "list-objects-v2",
    "--bucket",
    storage.archiveBucket,
    "--prefix",
    "sites/",
    "--query",
    "Contents[].{key:Key,size:Size}",
  ]);
  const result = recoveryInventory(
    objects,
    records,
    STATIC_SITE_DESTINATIONS,
    rollbacks,
  );
  const sources = await verifySource(result.covered);
  const summary = {
    timestamp: new Date().toISOString(),
    rollbackDays: flag.value,
    requiredSets: result.requiredSets,
    sites: Object.keys(STATIC_SITE_DESTINATIONS).length,
    sources,
    registeredObjects: result.covered.length,
    registeredBytes: result.covered.reduce((sum, item) => sum + item.size, 0),
    unregisteredObjects: result.unregistered.length,
    unregisteredBytes: result.unregistered.reduce(
      (sum, item) => sum + item.size,
      0,
    ),
  };
  if (values.manifest !== undefined) {
    await writeFile(values.manifest, JSON.stringify({ summary, ...result }), {
      flag: "wx",
      mode: 0o600,
    });
  }
  console.log(JSON.stringify(summary));
}

if (import.meta.main) {
  await main().catch((error: unknown) => {
    // Keep provider payloads, credentials and object paths out of operator logs.
    console.error(
      error instanceof Error && error.constructor === Error
        ? error.message
        : "Failed to read or validate site recovery evidence",
    );
    process.exitCode = 1;
  });
}
