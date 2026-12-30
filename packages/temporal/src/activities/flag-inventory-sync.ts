import { createTRPCClient, httpLink, TRPCClientError } from "@trpc/client";
import { z } from "zod/v4";
import {
  createAlertmanagerPoster,
  type AlertmanagerAlert,
} from "#lib/alertmanager.ts";
import { createStructuredLogger } from "#observability/logging.ts";
import {
  flagInventoryMetrics,
  type createFlagInventoryMetrics,
} from "#observability/metrics-flags.ts";
import {
  flagDeployments,
  type FlagDeployment,
} from "@shepherdjerred/feature-flags/deployments.ts";
import {
  describeFlagValueDrift,
  describeInvalidFlagValue,
  normalizeFlagsBaseUrl,
} from "@shepherdjerred/feature-flags/flags-drift.ts";
import {
  assertRetiredFlagsAreUnmanaged,
  retiredKeysForDeployment,
} from "@shepherdjerred/feature-flags/flags-reconcile.ts";
import { managedFlagInventory } from "@shepherdjerred/feature-flags/managed-flag-inventory.ts";
import { projectDeploymentFlags } from "@shepherdjerred/feature-flags/project-deployment.ts";
import type { AppRouter } from "@shepherdjerred/flags/trpc-contract.ts";
import {
  buildFlagDriftAlert,
  type FlagDriftAlertInput,
} from "#shared/alerts/flag-drift-alert.ts";

/** Audit label for this activity's machine writes to Flags (`X-Flags-Actor`). */
export const FLAGS_INVENTORY_SYNC_ACTOR = "temporal-flag-inventory-sync";

const REQUEST_TIMEOUT_MS = 30_000;
const MAX_RETIRE_ATTEMPTS = 3;
const log = createStructuredLogger("activities.flag-inventory-sync");

const UnknownDeploymentErrorDataSchema = z.object({
  code: z.literal("NOT_FOUND"),
});

/**
 * True when the Flags server is running an older build that has neither seeded
 * nor compiled `deployment` yet (`NOT_FOUND` with message `"unknown deployment"`).
 */
function isUnknownDeploymentError(error: unknown): boolean {
  if (!(error instanceof TRPCClientError)) return false;
  return (
    UnknownDeploymentErrorDataSchema.safeParse(error.data).success &&
    error.message === "unknown deployment"
  );
}

export type FlagInventoryResult = FlagDriftAlertInput & {
  readonly revision: number;
  readonly observedAt: string;
  readonly createdFlags: readonly string[];
  /** Declared by this worker's build, but not yet by the running server's. */
  readonly pendingFlags: readonly string[];
  readonly retiredFlags: readonly string[];
};

function requiredEnvironment(
  name: string,
  env: Readonly<Record<string, string | undefined>> = Bun.env,
): string {
  const value = env[name];
  if (value === undefined || value.length === 0) {
    throw new Error(`${name} is required for the Flags inventory reconciler`);
  }
  return value;
}

export type FlagsFetch = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

/**
 * The Flags management API's typed tRPC client, as this activity's machine
 * caller: the brokered token and its advisory audit label on every call.
 */
function flagsManagementClient(url: string, token: string, send: FlagsFetch) {
  const base = normalizeFlagsBaseUrl(url);
  if (token.trim() === "") {
    throw new Error(
      "FLAGS_MACHINE_TOKEN is required for Flags management operations",
    );
  }
  return createTRPCClient<AppRouter>({
    links: [
      httpLink({
        url: `${base}/trpc`,
        headers: {
          authorization: `Bearer ${token}`,
          "x-flags-actor": FLAGS_INVENTORY_SYNC_ACTOR,
        },
        // tRPC's `ResponseEsque` is narrower than Bun's `Response`, so hand
        // it only what `httpLink` reads (as toolkit's Tracker client does).
        fetch: async (target: string | URL | Request, init) => {
          const response = await send(target, {
            ...init,
            signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
          });
          return {
            status: response.status,
            ok: response.ok,
            headers: response.headers,
            json: (): Promise<unknown> => response.json(),
            text: () => response.text(),
            body: null,
          };
        },
      }),
    ],
  });
}

type FlagsManagementClient = ReturnType<typeof flagsManagementClient>;

/**
 * Retires the keys `retired-flag-declarations.ts` retires from this
 * deployment, at the document's revision; a concurrent write is retried, and
 * the retirement is read back.
 */
async function retireDeclaredKeys(
  client: FlagsManagementClient,
  deployment: FlagDeployment,
): Promise<readonly string[]> {
  const candidates = retiredKeysForDeployment(deployment);
  if (candidates.length === 0) return [];
  for (let attempt = 0; attempt < MAX_RETIRE_ATTEMPTS; attempt += 1) {
    let current;
    try {
      current = await client.deployments.get.query({
        deployment: deployment.id,
      });
    } catch (error) {
      if (isUnknownDeploymentError(error)) return [];
      throw error;
    }
    const live = new Set(current.flags.map((flag) => flag.key));
    const present = candidates.filter((key) => live.has(key));
    if (present.length === 0) return [];
    const outcome = await client.deployments.retire.mutate({
      deployment: deployment.id,
      expectedRevision: current.revision,
      keys: present,
    });
    // Someone wrote, or retired a key, since the read: read again.
    if (outcome.kind === "conflict" || outcome.kind === "missing") continue;
    if (outcome.kind === "invalid") {
      throw new Error(`Flags retirement refused in ${deployment.id}`);
    }
    const verified = await client.deployments.get.query({
      deployment: deployment.id,
    });
    const remaining = present.filter((key) =>
      verified.flags.some((flag) => flag.key === key),
    );
    if (remaining.length > 0) {
      throw new Error(
        `Flags retired key is still present in ${deployment.id}: ${remaining.join(",")}`,
      );
    }
    return present;
  }
  throw new Error(
    `Flags retirement conflict after ${String(MAX_RETIRE_ATTEMPTS)} attempts in ${deployment.id}`,
  );
}

type CreateMissingResult = {
  readonly created: readonly string[];
  readonly pending: readonly string[];
};

/**
 * Inserts declared keys the deployment lacks; live values are never touched.
 *
 * This worker and the Flags server deploy separately, and the server refuses a
 * whole batch that names a key its build does not declare. Those keys are left
 * out and reported as pending so the rest are still created. Any other refusal
 * fails.
 */
async function createMissingKeys(
  client: FlagsManagementClient,
  deployment: FlagDeployment,
): Promise<CreateMissingResult> {
  const projected = projectDeploymentFlags(deployment, managedFlagInventory);
  if (projected.length === 0) return { created: [], pending: [] };
  const create = (flags: typeof projected) =>
    client.deployments.createMissing.mutate({
      deployment: deployment.id,
      flags: [...flags],
    });
  let outcome;
  try {
    outcome = await create(projected);
  } catch (error) {
    if (isUnknownDeploymentError(error)) {
      return {
        created: [],
        pending: projected.map((flag) => flag.key),
      };
    }
    throw error;
  }
  let pending: readonly string[] = [];
  if (
    outcome.kind === "invalid" &&
    outcome.issues.length > 0 &&
    outcome.issues.every((issue) => issue.code === "undeclared")
  ) {
    const undeclared = new Set(outcome.issues.map((issue) => issue.key));
    pending = [...undeclared];
    const known = projected.filter((flag) => !undeclared.has(flag.key));
    if (known.length === 0) return { created: [], pending };
    outcome = await create(known);
  }
  if (outcome.kind === "saved") return { created: outcome.created, pending };
  const detail =
    outcome.kind === "invalid"
      ? outcome.issues
          .map((issue) => `${issue.key} ${issue.path}: ${issue.message}`)
          .join("; ")
      : `revision conflict at ${String(outcome.revision)}`;
  throw new Error(`Flags create-missing failed in ${deployment.id}: ${detail}`);
}

export type ReconcileFlagsInventoryOptions = {
  readonly url: string;
  readonly token: string;
  readonly alertmanagerUrl: string;
  readonly deployments?: readonly FlagDeployment[];
  /** The HTTP transport under the tRPC client; tests pass the server's. */
  readonly upstreamFetch?: FlagsFetch;
  readonly metrics?: ReturnType<typeof createFlagInventoryMetrics>;
  readonly postAlerts?: (alerts: readonly AlertmanagerAlert[]) => Promise<void>;
  readonly now?: () => Date;
};

export async function reconcileFlagsInventory(
  options: ReconcileFlagsInventoryOptions,
): Promise<FlagInventoryResult[]> {
  const deployments = options.deployments ?? flagDeployments;
  const metrics = options.metrics ?? flagInventoryMetrics;
  const clock = options.now ?? (() => new Date());
  const client = flagsManagementClient(
    options.url,
    options.token,
    options.upstreamFetch ?? fetch,
  );
  const observedTime = clock();
  const observedAt = observedTime.toISOString();

  assertRetiredFlagsAreUnmanaged(managedFlagInventory);
  const retiredByDeployment = new Map<string, readonly string[]>();
  for (const deployment of deployments) {
    retiredByDeployment.set(
      deployment.id,
      await retireDeclaredKeys(client, deployment),
    );
  }

  const createdByDeployment = new Map<string, CreateMissingResult>();
  for (const deployment of deployments) {
    createdByDeployment.set(
      deployment.id,
      await createMissingKeys(client, deployment),
    );
  }

  const diff = await client.diff.query();
  const diffByDeployment = new Map(
    diff.deployments.map((entry) => [entry.id, entry]),
  );

  const settled = await Promise.all(
    deployments.map(async (deployment): Promise<FlagInventoryResult | null> => {
      const creation = createdByDeployment.get(deployment.id);
      const deploymentDiff = diffByDeployment.get(deployment.id);
      if (deploymentDiff === undefined) {
        const pendingFlags =
          creation !== undefined && creation.pending.length > 0
            ? creation.pending
            : projectDeploymentFlags(deployment, managedFlagInventory).map(
                (flag) => flag.key,
              );
        metrics.observePending(deployment, pendingFlags);
        log(
          "warning",
          "Flags diff omitted declared deployment during build skew; skipping",
          {
            deployment: deployment.id,
            pendingFlagCount: pendingFlags.length,
          },
        );
        return null;
      }
      let document;
      try {
        document = await client.deployments.get.query({
          deployment: deployment.id,
        });
      } catch (error) {
        if (isUnknownDeploymentError(error)) {
          const pendingFlags =
            creation !== undefined && creation.pending.length > 0
              ? creation.pending
              : projectDeploymentFlags(deployment, managedFlagInventory).map(
                  (flag) => flag.key,
                );
          metrics.observePending(deployment, pendingFlags);
          log(
            "warning",
            "Flags deployment disappeared during build skew; skipping",
            {
              deployment: deployment.id,
              pendingFlagCount: pendingFlags.length,
            },
          );
          return null;
        }
        throw error;
      }
      metrics.observeDeployment(deployment, document.flags, observedTime);
      const pendingFlags = creation?.pending ?? [];
      metrics.observePending(deployment, pendingFlags);
      return {
        deployment: deployment.id,
        namespace: deployment.catalog,
        environment: deployment.stage,
        revision: document.revision,
        missingFlags: deploymentDiff.missing.map((flag) => flag.key),
        extraFlags: deploymentDiff.extra,
        contractMismatches: [
          ...deploymentDiff.drift.flatMap((entry) =>
            describeFlagValueDrift(entry.declared, entry.live),
          ),
          ...deploymentDiff.invalid.map((entry) =>
            describeInvalidFlagValue(entry),
          ),
        ],
        createdFlags: creation?.created ?? [],
        pendingFlags,
        retiredFlags: retiredByDeployment.get(deployment.id) ?? [],
        observedAt,
      };
    }),
  );
  const results = settled.flatMap((entry) => (entry === null ? [] : [entry]));

  const alertTime = clock();
  const poster =
    options.postAlerts ?? createAlertmanagerPoster(options.alertmanagerUrl);
  await poster(results.map((result) => buildFlagDriftAlert(result, alertTime)));
  return results;
}

export type FlagInventoryActivities = {
  checkFlagInventory: () => Promise<FlagInventoryResult[]>;
};

export async function checkFlagInventory(): Promise<FlagInventoryResult[]> {
  return reconcileFlagsInventory({
    url: requiredEnvironment("FLAGS_URL"),
    token: requiredEnvironment("FLAGS_MACHINE_TOKEN"),
    alertmanagerUrl: requiredEnvironment("ALERTMANAGER_URL"),
  });
}

export const flagInventoryActivities = {
  checkFlagInventory,
} satisfies FlagInventoryActivities;
