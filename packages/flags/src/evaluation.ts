import type {
  FlagsEvaluateInput,
  FlagsEvaluateRead,
  FlagsEvaluationContext,
  FlagsSnapshotRead,
} from "@shepherdjerred/feature-flags/flags-evaluation-router.ts";
import type { FlagsMetrics, FlagsSurface } from "./metrics.ts";
import type { FlagsRepository } from "./repository.ts";
import type { FlagsUsageTracker } from "./usage.ts";

/**
 * The snapshot and evaluate handlers both surfaces share: REST
 * (`GET …/snapshot`, `POST /v1/evaluate`) and tRPC (`evaluation.snapshot`,
 * `evaluation.evaluate`). `usage` is passed only on the evaluation listener:
 * its reads are consumers', while management-port reads come from tooling.
 * Only stored deployments and live keys are recorded, so unauthenticated
 * requests cannot grow the tracker.
 */
export async function readSnapshot(
  store: FlagsRepository,
  id: string,
  knownRevision: number | undefined,
  usage?: FlagsUsageTracker,
): Promise<FlagsSnapshotRead> {
  const revision = await store.revision(id);
  if (revision === undefined) return { kind: "unknown-deployment" };
  // A matching revision never loads the flags.
  if (knownRevision === revision) {
    usage?.recordFetch(id, 304);
    return { kind: "not-modified", revision };
  }
  const document = await store.document(id);
  if (document === undefined) return { kind: "unknown-deployment" };
  usage?.recordFetch(id, 200);
  return {
    kind: "snapshot",
    deployment: document.id,
    revision: document.revision,
    flags: document.flags,
  };
}

export async function readEvaluation(
  store: FlagsRepository,
  input: FlagsEvaluateInput,
  usage?: FlagsUsageTracker,
): Promise<FlagsEvaluateRead> {
  const evaluated = await store.evaluate(
    input.deployment,
    input.key,
    input.context ?? {},
  );
  if (evaluated.kind !== "unknown-deployment" && evaluated.kind !== "missing") {
    usage?.recordEvaluation(input.deployment, input.key);
  }
  return evaluated;
}

/** The tRPC context the evaluation procedures read, for one request. */
export function evaluationContext(input: {
  readonly store: FlagsRepository;
  readonly request: Request;
  readonly surface: FlagsSurface;
  readonly metrics: FlagsMetrics;
  readonly usage?: FlagsUsageTracker;
}): FlagsEvaluationContext["evaluation"] {
  const { store, usage } = input;
  return {
    credentialed: input.request.headers.get("authorization") !== null,
    snapshot: (id, knownRevision) =>
      readSnapshot(store, id, knownRevision, usage),
    evaluate: (body) => readEvaluation(store, body, usage),
    observe: (procedure, status) => {
      input.metrics.recordRequest(input.surface, "trpc", procedure, status);
    },
  };
}
