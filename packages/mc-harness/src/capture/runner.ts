import {
  CaptureInspectionSchema,
  PlayerCheckpointSchema,
} from "#protocol/capture.ts";
import { SnapshotSchema, RegionReadResponseSchema } from "#protocol/bridge.ts";
import { regionFingerprint } from "./admission.ts";
import type { CaptureRun } from "#protocol/capture-run.ts";
import { save } from "./model.ts";
import type { CaptureScene } from "./define.ts";
import { createDriver } from "./driver.ts";
import { restoreScene } from "./recovery.ts";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { withPublicationLock } from "#protocol/publication-lock.ts";
import { assertNoPendingRun } from "./pending.ts";
import { SandboxListResponseSchema } from "#protocol/ipc.ts";
import { isImportedWorld } from "#sandbox/map-provenance.ts";
import { assertLanding, assertOriginWorld } from "./landing.ts";

type ExecutionOptions = { recovery: boolean; ownedVenue: boolean };

export async function runScene(
  directory: string,
  scene: CaptureScene,
  run: CaptureRun,
  options: boolean | ExecutionOptions = false,
): Promise<CaptureRun> {
  const lock = path.join(
    path.dirname(directory),
    "locks",
    `${encodeURIComponent(run.target)}-${run.name}`,
  );
  await mkdir(lock, { recursive: true, mode: 0o700 });
  return withPublicationLock(lock, () =>
    executeScene(
      directory,
      scene,
      run,
      typeof options === "boolean"
        ? { recovery: options, ownedVenue: false }
        : options,
    ),
  );
}

async function executeScene(
  directory: string,
  scene: CaptureScene,
  run: CaptureRun,
  { recovery, ownedVenue }: ExecutionOptions,
): Promise<CaptureRun> {
  let driver: Awaited<ReturnType<typeof createDriver>>;
  try {
    if (!recovery && run.target === "live")
      throw new Error(
        "Stateful capture scenes require a disposable real-map sandbox",
      );
    if (!recovery) await assertNoPendingRun(directory, run);
    driver = await createDriver(directory, run);
  } catch (error) {
    run.error = error instanceof Error ? error.message : String(error);
    run.state = run.checkpoint === null ? "failed" : "needs-recovery";
    await save(directory, run);
    return run;
  }
  const stage = { cleaning: false };
  const restore = async () => {
    stage.cleaning = true;
    await restoreScene(directory, scene, run, driver);
  };
  try {
    if (!recovery)
      await captureScene({ directory, scene, run, driver, ownedVenue });
    await restore();
    run.state = run.error === "" ? "complete" : "failed";
  } catch (error) {
    run.error = error instanceof Error ? error.message : String(error);
    await recoverFailure(run, stage.cleaning, restore);
  }
  await save(directory, run);
  return run;
}

async function recoverFailure(
  run: CaptureRun,
  cleaning: boolean,
  restore: () => Promise<void>,
): Promise<void> {
  if (cleaning) {
    run.state = "needs-recovery";
    return;
  }
  run.state = "failed";
  if (run.checkpoint === null) return;
  try {
    await restore();
    run.state = "failed";
  } catch (error) {
    run.error += `; cleanup: ${String(error)}`;
    run.state = "needs-recovery";
  }
}

async function admitMap(
  run: CaptureRun,
  driver: Awaited<ReturnType<typeof createDriver>>,
): Promise<void> {
  run.server = driver.worldInfo;
  if (run.target !== "live") {
    const { sandboxes } = await driver.transport.request(
      SandboxListResponseSchema,
      "GET",
      "/sandboxes",
    );
    const target = sandboxes.find((sandbox) => sandbox.id === run.target);
    if (target?.world === "real-map" && target.mapSource !== undefined)
      run.mapSource = target.mapSource;
    if (
      run.mapSource !== undefined &&
      ![run.box, ...(run.interactionSites ?? [])].every((site) =>
        isImportedWorld(run.mapSource, site.world, run.server),
      )
    )
      throw new Error(
        "The selected world is not covered by the imported map provenance",
      );
  }
}

async function inspectTerrain(
  driver: Awaited<ReturnType<typeof createDriver>>,
  run: CaptureRun,
  scene: CaptureScene,
) {
  const { transport } = driver;
  const region = await transport.world(
    RegionReadResponseSchema,
    "region-read",
    run.box,
  );
  if (region.blockEntities.length > 0)
    throw new Error(
      "Site contains existing block entities; choose another wilderness site",
    );
  run.baseline = regionFingerprint(region);
  const { inspection } = await transport.world(
    CaptureInspectionSchema,
    "capture-inspect",
    run.box,
  );
  if (run.target === "live" && inspection["wilderness"] !== "true")
    throw new Error("Fixture area is not entirely wilderness");
  for (const key of scene.inspectors)
    if (
      !(key in inspection) ||
      (key !== "wilderness" && inspection[key] !== "")
    )
      throw new Error(`Site has existing or unavailable ${key} state`);
  run.inspection = inspection;
}

async function captureScene({
  directory,
  scene,
  run,
  driver,
  ownedVenue,
}: {
  directory: string;
  scene: CaptureScene;
  run: CaptureRun;
  driver: Awaited<ReturnType<typeof createDriver>>;
  ownedVenue: boolean;
}): Promise<void> {
  const { transport, context, status } = driver;
  await admitMap(run, driver);
  if (ownedVenue && (run.mode !== "venue" || run.mapSource === undefined))
    throw new Error("Venue capture requires an owned imported map");
  if (!ownedVenue) await inspectTerrain(driver, run, scene);
  const player = await status();
  if (!player.connected) throw new Error("Client disconnected");
  assertOriginWorld(player, driver.world.key);
  run.origin = {
    world: player.world,
    position: player.position,
    yaw: player.yaw,
    pitch: player.pitch,
  };
  const checkpoint = await transport.world(
    PlayerCheckpointSchema,
    "capture-player",
    { name: run.name },
  );
  await assertLanding(
    transport,
    run.box.world,
    player.position,
    checkpoint.allowFlight && checkpoint.flying,
  );
  run.checkpoint = checkpoint;
  run.state = "checkpoint";
  await save(directory, run);
  await context.teleport(context.at(...scene.staging), 0, 0);
  if (!ownedVenue) {
    const snapshot = await transport.world(SnapshotSchema, "snapshot", {
      box: run.box,
      label: run.id,
    });
    run.snapshot = snapshot.id;
  }
  run.state = "setup";
  await save(directory, run);
  // The original inventory is durable before any temporary demo items are introduced.
  if (!ownedVenue) await context.command(`minecraft:clear ${run.name}`);
  await scene.setup(context);
  run.state = "capture";
  await save(directory, run);
  await scene.run(context);
}
