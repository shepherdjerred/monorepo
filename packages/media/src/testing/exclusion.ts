import path from "node:path";
import { readFile, writeFile } from "node:fs/promises";
import type { FileContext } from "#automation/files/types.ts";
import type { Database } from "#infrastructure/database.ts";
import {
  preparePlan,
  digest,
  textDigest,
} from "#automation/plex-exclusion/evidence.ts";
import { requirePlexExclusionDatabaseProof } from "#automation/plex-exclusion/proof.ts";
import type { PlexExclusionPlan } from "#shared/plex-exclusion.ts";

/** Install both markers in the disposable namespace. Validate their bytes on every use. */
export async function configureTestExclusion(
  files: FileContext,
  ownerId: string,
  serverMachineId: string,
) {
  for (const kind of ["movies", "tv"] as const)
    files.roots[kind] = {
      ...files.roots[kind],
      controlPolicy: "plex-excluded",
    };
  for (const proof of await grantTestExclusionProofs(
    files.db,
    ownerId,
    serverMachineId,
  )) {
    const kind = proof.libraryRoot === "/data/movies" ? "movies" : "tv";
    await writeFile(
      path.join(files.roots[kind].library, ".plexignore"),
      proof.rootMarkerAfter,
    );
    await writeFile(
      path.join(files.roots[kind].control, ".plexignore"),
      proof.controlMarkerAfter,
    );
  }
  files.verifyPlexExclusion = async (roots) => {
    const kind =
      roots.library === files.roots.movies.library
        ? "movies"
        : roots.library === files.roots.tv.library
          ? "tv"
          : null;
    if (kind === null || roots.control !== files.roots[kind].control)
      throw new Error("Native fixture exclusion targets another namespace");
    const proof = await requirePlexExclusionDatabaseProof(files.db, {
      library: `/data/${kind}`,
      control: `/data/${kind}/.media-control`,
    });
    const [root, control] = await Promise.all([
      readFile(path.join(roots.library, ".plexignore"), "utf8"),
      readFile(path.join(roots.control, ".plexignore"), "utf8"),
    ]);
    if (
      textDigest(root) !== proof.rootMarkerSha256 ||
      textDigest(control) !== proof.controlMarkerSha256
    )
      throw new Error("Native fixture actual scanner marker bytes changed");
  };
}

/** Synthetic scanner observations for disposable DB tests; the production validator remains active. */
export async function grantTestExclusionProofs(
  db: Database,
  ownerId: string,
  serverMachineId = "server",
) {
  const runtime = await db.mediaRuntimeState.findUniqueOrThrow({
    where: { id: "singleton" },
  });
  const plans = [];
  for (const kind of ["movie", "episode"] as const) {
    const libraryRoot = kind === "movie" ? "/data/movies" : "/data/tv";
    const now = Date.now();
    const plan = preparePlan({
      runId: crypto.randomUUID(),
      recoveryEpoch: runtime.recoveryEpoch,
      runtimeVersion: runtime.version,
      libraryRoot,
      rootMarkerBefore: null,
      controlMarkerBefore: null,
      topology: {
        serverMachineId,
        serverVersion: "synthetic-fixture",
        sectionId: kind === "movie" ? "1" : "2",
        sectionUuid: `section-${kind}`,
        kind,
        scanner: "synthetic",
        agent: "synthetic",
        locations: [libraryRoot],
        scannedAt: 1,
        refreshing: false,
      },
    });
    const planDigest = digest(plan);
    const evidence = {
      procedureVersion: 1,
      planDigest,
      probeSha256: textDigest("synthetic-probe"),
      rootMarkerSha256: textDigest(plan.rootMarkerAfter),
      controlMarkerSha256: textDigest(plan.controlMarkerAfter),
      stagedAt: new Date(now - 60_000).toISOString(),
      scanRequestedAt: new Date(now - 59_000).toISOString(),
      activityId: null,
      first: scan(plan, {
        observedAt: now - 40_000,
        scannedAt: now - 50_000,
        visible: true,
      }),
      second: scan(plan, {
        observedAt: now - 30_000,
        scannedAt: now - 50_000,
        visible: true,
      }),
      filesCleanedAt: new Date(now - 25_000).toISOString(),
      topologyCheckedAt: new Date(now).toISOString(),
      cleanup: {
        state: "verified",
        activityId: null,
        requestedAt: new Date(now - 24_000).toISOString(),
        first: scan(plan, {
          observedAt: now - 15_000,
          scannedAt: now - 20_000,
          visible: false,
        }),
        second: scan(plan, {
          observedAt: now - 5000,
          scannedAt: now - 20_000,
          visible: false,
        }),
      },
    };
    await db.plexExclusionRun.create({
      data: {
        id: plan.runId,
        ownerId,
        state: "verified",
        recoveryEpoch: runtime.recoveryEpoch,
        runtimeVersion: runtime.version,
        planDigest,
        plan,
        journal: {},
      },
    });
    await db.plexExclusionProof.create({
      data: {
        runId: plan.runId,
        serverMachineId: plan.topology.serverMachineId,
        serverVersion: plan.topology.serverVersion,
        sectionId: plan.topology.sectionId,
        sectionUuid: plan.topology.sectionUuid,
        libraryRoot,
        controlRoot: plan.controlRoot,
        rootMarkerSha256: evidence.rootMarkerSha256,
        controlMarkerSha256: evidence.controlMarkerSha256,
        configurationDigest: plan.configurationDigest,
        recoveryEpoch: runtime.recoveryEpoch,
        evidence,
        verifiedAt: new Date(now),
      },
    });
    await requirePlexExclusionDatabaseProof(db, {
      library: libraryRoot,
      control: plan.controlRoot,
    });
    plans.push(plan);
  }
  return plans;
}
function scan(
  plan: PlexExclusionPlan,
  input: { observedAt: number; scannedAt: number; visible: boolean },
) {
  const inventory = {
    itemCount: input.visible ? 1 : 0,
    parts: input.visible
      ? [{ ratingKey: "99", partId: 1, path: plan.positivePath }]
      : [],
  };
  return {
    topology: {
      ...plan.topology,
      scannedAt: Math.floor(input.scannedAt / 1000),
    },
    inventory: { ...inventory, digest: digest(inventory) },
    observedAt: new Date(input.observedAt).toISOString(),
    activeActivityIds: [],
  };
}
