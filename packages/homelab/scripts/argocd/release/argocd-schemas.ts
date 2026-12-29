import { optionalEnv } from "@shepherdjerred/root-scripts/lib/run.ts";
import { z } from "zod";
import {
  releasePollDelayMs,
  releaseScheduleHelpers,
} from "#scripts/argocd/argocd-release-scheduling.ts";

const DEFAULT_CHARTMUSEUM_ORIGIN = "https://charts.tailnet-1a49.ts.net";
const DEFAULT_HEALTH_TIMEOUT_S = 300;
const DEFAULT_SYNC_TIMEOUT_S = 300;
const DEFAULT_DELETION_TIMEOUT_S = 120;
const POLL_INTERVAL_MS = 10_000;
const CHARTMUSEUM_MAX_ATTEMPTS = 3;
const CHARTMUSEUM_REQUEST_TIMEOUT_MS = 10_000;
const CHARTMUSEUM_RETRY_BASE_DELAY_MS = 100;
const AUTO_SYNC_SETTLE_ATTEMPTS = 7;

const RecordSchema = z.record(z.string(), z.unknown());
const BuildRevisionSchema = z.string().regex(/^2\.0\.0-\d+$/);
const SyncRequestIdSchema = z.uuid();
const SyncOperationIdSchema = z.uuid();
const ReleasePhaseSchema = z.enum(["stage", "batch", "prune", "child"]);
const OperationStartedAtSchema = z.iso.datetime({ offset: true }).optional();
const PollIntervalSchema = z.coerce.number().int().positive();

const ExpectedApplicationsSchema = z.array(
  z.object({
    name: z.string().min(1),
    revision: BuildRevisionSchema,
    prune: z.boolean().default(false),
  }),
);
const ApplicationSourceSchema = z
  .object({
    repoURL: z.string(),
    chart: z.string().optional(),
    targetRevision: z.string().min(1),
  })
  .loose();
const RenderedApplicationSchema = z
  .object({
    apiVersion: z.string(),
    kind: z.literal("Application"),
    metadata: z
      .object({
        name: z.string(),
        annotations: z.record(z.string(), z.string()).optional(),
      })
      .loose(),
    spec: z
      .object({
        source: ApplicationSourceSchema,
        syncPolicy: z.record(z.string(), z.unknown()).optional(),
      })
      .loose(),
  })
  .loose();
const RenderedObjectSchema = z.object({ kind: z.string() }).loose();
const ActiveOperationResourceSchema = z.object({
  group: z.string().optional(),
  kind: z.string().min(1),
  name: z.string().min(1),
  namespace: z.string().optional(),
});
const OperationInfoEntriesSchema = z
  .object({
    info: z.array(z.object({ name: z.string(), value: z.string() })).optional(),
  })
  .loose();
const RootDeploymentHistorySchema = z.object({
  status: z.object({
    history: z
      .array(
        z.object({
          id: z.number().int().nonnegative(),
          revision: z.string().regex(/^2\.0\.0-\d+$/),
        }),
      )
      .min(1),
  }),
});
const ReconcileApplicationSchema = z.object({
  status: z
    .object({
      history: z
        .array(
          z.object({
            id: z.number().int().nonnegative(),
            revision: z.string().min(1),
            source: ApplicationSourceSchema.optional(),
          }),
        )
        .optional(),
      sync: z
        .object({ status: z.string(), revision: z.string().optional() })
        .optional(),
      operationState: z
        .object({
          phase: z.string(),
          syncResult: z.object({ revision: z.string().optional() }).optional(),
        })
        .optional(),
    })
    .optional(),
});
const ActiveSyncRequestSchema = z.object({
  resources: z.array(ActiveOperationResourceSchema).optional(),
  manifests: z.array(z.string()).optional(),
  prune: z.boolean().optional(),
  source: ApplicationSourceSchema.optional(),
  syncOptions: z.array(z.string()).optional(),
});
const DeclaredSyncOptionsSchema = z.object({
  spec: z
    .object({
      source: ApplicationSourceSchema.optional(),
      syncPolicy: z
        .object({ syncOptions: z.array(z.string()).optional() })
        .loose()
        .optional(),
    })
    .loose()
    .optional(),
});

type SyncOperationResourceShape = {
  readonly group: string;
  readonly kind: string;
  readonly name: string;
  readonly namespace?: string;
};

function parseBuildRevision(value: unknown): string {
  return BuildRevisionSchema.parse(value);
}
function asRecord(value: unknown): Record<string, unknown> | undefined {
  const parsed = RecordSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}
function chartMuseumOrigin(): string {
  return (
    optionalEnv("CHARTMUSEUM_ORIGIN") ?? DEFAULT_CHARTMUSEUM_ORIGIN
  ).replace(/\/$/, "");
}
function expectedSyncOptions(app: Record<string, unknown>): readonly string[] {
  return (
    DeclaredSyncOptionsSchema.parse(app).spec?.syncPolicy?.syncOptions ?? []
  );
}
function declaredApplicationSource(
  app: Record<string, unknown>,
): z.infer<typeof ApplicationSourceSchema> | undefined {
  return DeclaredSyncOptionsSchema.parse(app).spec?.source;
}
function resourceIdentityKey(
  group: string,
  kind: string,
  name: string,
): string {
  return JSON.stringify([group, kind, name]);
}
function operationSelectorIdentities(
  resources: readonly SyncOperationResourceShape[],
): ReadonlySet<string> {
  const identities = resources.map(({ group, kind, name, namespace }) =>
    JSON.stringify([group, kind, name, namespace ?? ""]),
  );
  const unique = new Set(identities);
  if (unique.size !== identities.length) {
    throw new Error(
      "Sync operation contains duplicate group/kind/namespace/name identities",
    );
  }
  return unique;
}
function operationResourceIdentities(
  resources: readonly SyncOperationResourceShape[],
): ReadonlySet<string> {
  const identities = resources.map(({ group, kind, name }) =>
    resourceIdentityKey(group, kind, name),
  );
  const unique = new Set(identities);
  if (unique.size !== identities.length) {
    throw new Error(
      "Sync operation contains duplicate group/kind/name identities",
    );
  }
  return unique;
}
function resourceIdentitySetsEqual(
  left: ReadonlySet<string>,
  right: ReadonlySet<string>,
): boolean {
  return (
    left.size === right.size &&
    [...left].every((identity) => right.has(identity))
  );
}
function operationPollIntervalMs(elapsedMs = 0): number {
  const configured = optionalEnv("ARGOCD_POLL_INTERVAL_MS");
  return configured === null
    ? releasePollDelayMs(elapsedMs, Number.POSITIVE_INFINITY)
    : PollIntervalSchema.parse(configured);
}
async function sleepUntilNextOperationPoll(
  deadline: number,
  startedAt: number,
): Promise<void> {
  const now = Date.now();
  const remaining = deadline - now;
  if (remaining > 0) {
    await Bun.sleep(
      Math.min(operationPollIntervalMs(now - startedAt), remaining),
    );
  }
}

type ExpectedApp = z.infer<typeof ExpectedApplicationsSchema>[number];
type RenderedApp = z.infer<typeof RenderedApplicationSchema>;
type AppSource = z.infer<typeof ApplicationSourceSchema>;

type ReleaseReconciliationTarget = {
  readonly name: string;
  readonly order: number;
  readonly prune: boolean;
  readonly repositoryRelease: boolean;
  readonly revision: string;
  readonly source: AppSource;
  readonly wave: number;
};

function applicationSyncWave(application: RenderedApp): number {
  const raw =
    application.metadata.annotations?.["argocd.argoproj.io/sync-wave"] ?? "0";
  if (!/^-?\d+$/.test(raw))
    throw new Error(
      `Application ${application.metadata.name} has invalid sync wave ${raw}`,
    );
  const wave = Number(raw);
  if (!Number.isSafeInteger(wave))
    throw new TypeError(
      `Application ${application.metadata.name} has unsafe sync wave ${raw}`,
    );
  return wave;
}

function indexExpectedApplications(
  expected: readonly ExpectedApp[],
  rootAppName: string,
): Map<string, ExpectedApp> {
  const expectedByName = new Map<string, ExpectedApp>();
  for (const application of expected) {
    if (expectedByName.has(application.name))
      throw new Error(
        `Expected release inventory contains duplicate Application ${application.name}`,
      );
    expectedByName.set(application.name, application);
  }
  if (!expectedByName.delete(rootAppName))
    throw new Error(
      `Expected release inventory is missing the ${rootAppName} revision`,
    );
  return expectedByName;
}

function releaseReconciliationTargets(options: {
  readonly manifests: readonly string[];
  readonly expected: readonly ExpectedApp[];
  readonly rootAppName: string;
  readonly isDelegated: (parsed: unknown) => boolean;
  readonly repositoryChartUrls: ReadonlySet<string>;
}): readonly ReleaseReconciliationTarget[] {
  const { manifests, expected, rootAppName, isDelegated, repositoryChartUrls } =
    options;
  const expectedByName = indexExpectedApplications(expected, rootAppName);
  const targets: ReleaseReconciliationTarget[] = [];
  for (const [order, manifestSource] of manifests.entries()) {
    const parsed: unknown = JSON.parse(manifestSource);
    if (RenderedObjectSchema.parse(parsed).kind !== "Application") continue;
    const application = RenderedApplicationSchema.parse(parsed);
    if (application.metadata.name === rootAppName) continue;
    if (isDelegated(parsed)) {
      expectedByName.delete(application.metadata.name);
      continue;
    }
    const published = expectedByName.get(application.metadata.name);
    if (
      published === undefined &&
      application.spec.source.chart !== undefined &&
      repositoryChartUrls.has(application.spec.source.repoURL)
    )
      throw new Error(
        `Release inventory is missing repository Application ${application.metadata.name}`,
      );
    expectedByName.delete(application.metadata.name);
    const automated = asRecord(application.spec.syncPolicy?.["automated"]);
    targets.push({
      name: application.metadata.name,
      order,
      prune: published?.prune ?? automated?.["prune"] === true,
      repositoryRelease: published !== undefined,
      revision: published?.revision ?? application.spec.source.targetRevision,
      source: application.spec.source,
      wave: applicationSyncWave(application),
    });
  }
  if (expectedByName.size > 0)
    throw new Error(
      `Release inventory contains Applications absent from the exact root revision: ${[...expectedByName.keys()].toSorted().join(", ")}`,
    );
  return targets.toSorted(
    (left, right) => left.wave - right.wave || left.order - right.order,
  );
}

type OpSummary = {
  readonly hasLiveOperation: boolean;
  readonly liveOperationId: string | null;
  readonly liveRequestId: string | null;
  readonly liveRevision: string | undefined;
  readonly operationId: string | null;
  readonly requestId: string | null;
  readonly revision: string | undefined;
  readonly startedAt: string | undefined;
};

function operationDescription(op: OpSummary): string {
  return `${op.requestId ?? "without a request ID"} at ${op.revision ?? "unknown revision"} (${op.operationId ?? "without an operation ID"})`;
}
function liveOperationDescription(op: OpSummary): string {
  return `${op.liveRequestId ?? "without a request ID"} at ${op.liveRevision ?? "unknown revision"} (${op.liveOperationId ?? "without an operation ID"})`;
}
function requireLiveOperationId(op: OpSummary, appName: string): string {
  if (op.liveOperationId === null)
    throw new Error(
      `Refusing active ${appName} operation without a CI operation ID`,
    );
  return SyncOperationIdSchema.parse(op.liveOperationId);
}
function recoveryLiveOperationId(op: OpSummary): string | null | undefined {
  if (!op.hasLiveOperation) return undefined;
  return op.liveOperationId === null
    ? null
    : SyncOperationIdSchema.parse(op.liveOperationId);
}
function operationStartedAfter(
  op: OpSummary,
  startedAt: string | undefined,
): boolean {
  return (
    op.startedAt !== undefined &&
    startedAt !== undefined &&
    Date.parse(op.startedAt) > Date.parse(startedAt)
  );
}

export const argocdSchemas = {
  DEFAULT_HEALTH_TIMEOUT_S,
  DEFAULT_SYNC_TIMEOUT_S,
  DEFAULT_DELETION_TIMEOUT_S,
  POLL_INTERVAL_MS,
  CHARTMUSEUM_MAX_ATTEMPTS,
  CHARTMUSEUM_REQUEST_TIMEOUT_MS,
  CHARTMUSEUM_RETRY_BASE_DELAY_MS,
  AUTO_SYNC_SETTLE_ATTEMPTS,
  RecordSchema,
  SyncRequestIdSchema,
  SyncOperationIdSchema,
  ReleasePhaseSchema,
  OperationStartedAtSchema,
  PollIntervalSchema,
  ExpectedApplicationsSchema,
  ApplicationSourceSchema,
  RenderedApplicationSchema,
  RenderedObjectSchema,
  ActiveOperationResourceSchema,
  OperationInfoEntriesSchema,
  RootDeploymentHistorySchema,
  ReconcileApplicationSchema,
  ActiveSyncRequestSchema,
  DeclaredSyncOptionsSchema,
  parseBuildRevision,
  asRecord,
  chartMuseumOrigin,
  expectedSyncOptions,
  declaredApplicationSource,
  resourceIdentity: resourceIdentityKey,
  operationSelectorIdentities,
  operationResourceIdentities,
  resourceIdentitySetsEqual,
  sleepUntilNextOperationPoll,
  releaseReconciliationTargets,
  operationDescription,
  liveOperationDescription,
  requireLiveOperationId,
  recoveryLiveOperationId,
  operationStartedAfter,
  ...releaseScheduleHelpers,
} as const;
