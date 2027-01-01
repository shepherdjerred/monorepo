import { Context } from "@temporalio/activity";
import { z } from "zod";
import { withActivityHeartbeat } from "#activities/activity-heartbeat.ts";
import { argoApplicationRequest } from "#lib/delivery/argo-client.ts";
import { effectSignal } from "#lib/delivery/model/effect-signal.ts";
import {
  verifyArgoRelease as verifyOwnedArgoRelease,
  observePendingArgoRelease,
} from "#lib/delivery/argocd-proof.ts";
import { forumSyncPrunes } from "#lib/delivery/forum-prune.ts";
import { arcadeSyncPrunes } from "#lib/delivery/arcade/prune.ts";
import { alertDashboardSyncPrunes } from "#lib/delivery/alert-dashboard/prune.ts";
import { serviceProbesSyncPrunes } from "#lib/delivery/service-probes/prune.ts";
import { clusterObservabilitySyncPrunes } from "#lib/delivery/cluster-observability/prune.ts";
import { livemapSyncPrunes } from "#lib/delivery/livemap/prune.ts";
import { selectionRelease } from "#lib/delivery/retired-route-prune.ts";
import { enforcementStagingSyncPrunes } from "#lib/delivery/network-policy/enforcement-staging-sync-prune.ts";
import { redactSecrets } from "#shared/redact.ts";
import {
  deliverySelectionPatch,
  type DeliverySelection,
} from "homelab/scripts/argocd/argocd-delivery.ts";

export async function argoRequest(
  path: string,
  body?: unknown,
): Promise<unknown> {
  return await argoApplicationRequest(path, body, effectSignal());
}

/** The retired root Application is never consulted; Delivery owns each Application body. */
export async function selectArgoRelease(selection: DeliverySelection) {
  const path = encodeURIComponent(selection.application);
  const current = await argoRequest(path);
  const patch = deliverySelectionPatch(current, selection);
  await argoRequest(path, { patch: JSON.stringify(patch), patchType: "json" });
}

/** Existing CLI retains immutable-field and exact operation ownership checks. */
export async function syncArgoRelease(
  selection: DeliverySelection,
  operationId: string,
) {
  const release = selectionRelease(selection);
  const prune =
    (await forumSyncPrunes(selection, argoRequest)) ||
    (await arcadeSyncPrunes(selection, argoRequest)) ||
    (await alertDashboardSyncPrunes(release, argoRequest)) ||
    (await serviceProbesSyncPrunes(release, argoRequest)) ||
    (await clusterObservabilitySyncPrunes(release, argoRequest)) ||
    (await livemapSyncPrunes(release, argoRequest)) ||
    (await enforcementStagingSyncPrunes(release, argoRequest));
  await runGuardedArgoCommand(
    [
      "sync-managed",
      selection.application,
      "--revision",
      selection.revision,
      "--request-id",
      operationId,
      ...(prune ? ["--prune"] : []),
      "--timeout",
      "1200",
    ],
    { operationId, application: selection.application },
  );
}

/** The tail of a guarded command's stderr kept as its failure evidence. */
export const GUARDED_ARGO_OUTPUT_LIMIT = 3500;

/**
 * A guarded Argo command exited non-zero. `output` is the redacted tail of
 * its stderr, where the command explains a refusal (such as apply-safety
 * findings), so the reason survives into Workflow history and evidence.
 */
export class GuardedArgoCommandError extends Error {
  override readonly name = "GuardedArgoCommandError";
  readonly command: string;
  readonly exitCode: number;
  readonly output: string;

  constructor(command: string, exitCode: number, output: string) {
    super(
      `Guarded Argo ${command} failed; inspect the recorded request before retrying${
        output === "" ? "" : `\n${output}`
      }`,
    );
    this.command = command;
    this.exitCode = exitCode;
    this.output = output;
  }
}

async function stderrTail(stream: ReadableStream<Uint8Array>) {
  const decoder = new TextDecoder();
  let text = "";
  for await (const chunk of stream)
    text = (text + decoder.decode(chunk, { stream: true })).slice(
      -GUARDED_ARGO_OUTPUT_LIMIT,
    );
  return text + decoder.decode();
}

/**
 * Runs one subcommand of the guarded Argo CLI bundled into the worker image,
 * heartbeating with `details` and killing it on cancellation or when a model
 * step loses its lease.
 */
export async function runGuardedArgoCommand(
  args: string[],
  details: { operationId: string; application: string },
) {
  const context = Context.current();
  const signal = effectSignal();
  const isBunfs = import.meta.url.startsWith("file:///$bunfs/");
  const bundled = isBunfs
    ? "/app/packages/temporal/dist/delivery-argocd.js"
    : new URL("../../../dist/delivery-argocd.js", import.meta.url).pathname;
  const command =
    Bun.env["ENVIRONMENT"] === "production"
      ? bundled
      : isBunfs
        ? "/app/packages/homelab/scripts/argocd/argocd.ts"
        : new URL(
            "../../../../homelab/scripts/argocd/argocd.ts",
            import.meta.url,
          ).pathname;
  if (!(await Bun.file(command).exists()))
    throw new Error(
      "Required guarded Argo command is missing from the worker image",
    );
  const process = Bun.spawn(["bun", command, ...args], {
    cwd: isBunfs
      ? "/app"
      : new URL("../../../../../", import.meta.url).pathname,
    stdin: "ignore",
    stdout: "ignore",
    stderr: "pipe",
    env: {
      PATH: Bun.env["PATH"],
      ARGOCD_SERVER_URL: Bun.env["ARGOCD_SERVER_URL"],
      ARGOCD_TOKEN: Bun.env["ARGOCD_TOKEN"],
    },
    windowsHide: true,
  });
  const cancel = () => {
    process.kill("SIGKILL");
  };
  signal.addEventListener("abort", cancel, { once: true });
  await withActivityHeartbeat(
    {
      intervalMs: 10_000,
      heartbeat: () => {
        context.heartbeat(details);
      },
    },
    async () => {
      const output = stderrTail(process.stderr);
      try {
        if (signal.aborted) cancel();
        const exitCode = await process.exited;
        const stderr = await output;
        const explanation = redactSecrets(stderr.trim(), [
          Bun.env["ARGOCD_TOKEN"],
        ]);
        if (exitCode !== 0)
          throw new GuardedArgoCommandError(
            args[0] ?? "command",
            exitCode,
            explanation,
          );
      } finally {
        signal.removeEventListener("abort", cancel);
      }
    },
  );
}

export function verifyArgoRelease(
  input: unknown,
  selection: DeliverySelection,
  operationId: string,
) {
  return verifyOwnedArgoRelease(input, selection, operationId);
}

/** Wait for owned status propagation without repeating native effects. */
export async function waitForArgoRelease(
  selection: DeliverySelection,
  requestId: string,
  effects: {
    read: () => Promise<unknown>;
    fence: () => Promise<void>;
    wait: (milliseconds: number) => Promise<unknown>;
  },
) {
  let identity: string | undefined;
  let operation: string | undefined;
  for (let attempt = 0; attempt < 60; attempt++) {
    await effects.fence();
    const application = await effects.read();
    const uid = z
      .object({ metadata: z.object({ uid: z.string().min(1) }) })
      .parse(application).metadata.uid;
    if (identity !== undefined && identity !== uid)
      throw new Error("Application incarnation changed while waiting");
    identity = uid;
    deliverySelectionPatch(application, selection);
    const observed = observePendingArgoRelease(
      application,
      selection,
      requestId,
    );
    if (operation !== undefined && operation !== observed.operationId)
      throw new Error("Owned operation changed while waiting");
    operation = observed.operationId;
    if (observed.sync === "Synced" && observed.health === "Healthy")
      return verifyArgoRelease(application, selection, requestId);
    if (attempt < 59) await effects.wait(5000);
  }
  throw new Error(
    "Timed out waiting for genuine Synced Healthy release observation",
  );
}
