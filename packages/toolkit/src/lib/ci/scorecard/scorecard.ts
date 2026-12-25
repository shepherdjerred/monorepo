import { pipelineHistory } from "#lib/ci/history.ts";
import { latencyReport } from "#lib/ci/latency.ts";
import { isCanceledPipeline } from "#lib/ci/status.ts";
import {
  metric,
  section,
  woodpeckerQueue,
  type LoadSection,
  type Metric,
} from "#lib/ci/load.ts";
import type {
  WoodpeckerConfig,
  WoodpeckerPipeline,
} from "#lib/woodpecker/ci.ts";
import {
  formatImages,
  imagesScorecard,
  type ImagesScorecard,
} from "./images.ts";
import {
  formatIncidents,
  readIncidents,
  type IncidentScorecard,
} from "./incidents.ts";
import { spread, spreadLine, type Spread } from "./spread.ts";
import { formatTrains, readTrains, type TrainScorecard } from "./trains.ts";
import { formatWrites, poolWrites, type WritesScorecard } from "./writes.ts";

/** A pipeline whose status is a verdict; killed and canceled ones are not. */
const VERDICT_STATUSES = new Set(["success", "failure", "error"]);

/** One `verify` step pod: how long it took to start after its creation. */
export type VerifyPod = {
  readonly pod: string;
  readonly commit: string;
  readonly createdAt: number;
  /**
   * Pod created to container started: Kueue admission, scheduling and image
   * pull. Woodpecker marks the step started when it creates the pod, so the
   * API cannot see this wait.
   */
  readonly gateSeconds: number;
};

function podLabel(sample: Metric, label: string): string {
  const value = sample.metric[label];
  if (value === undefined)
    throw new Error(`Verify pod sample lacks the ${label} label`);
  return value;
}

/** Join the gate-seconds and creation-time samples of verify step pods. */
export function verifyPods(
  gates: readonly Metric[],
  created: readonly Metric[],
): VerifyPod[] {
  const createdAt = new Map(
    created.map((sample) => [podLabel(sample, "pod"), Number(sample.value[1])]),
  );
  return gates.flatMap((sample) => {
    const pod = podLabel(sample, "pod");
    const at = createdAt.get(pod);
    return at === undefined
      ? []
      : [
          {
            pod,
            commit: podLabel(sample, "label_ci_sjer_red_commit"),
            createdAt: at,
            gateSeconds: Number(sample.value[1]),
          },
        ];
  });
}

export type PipelineScorecard = {
  readonly readyPr: {
    /** Ready-PR pipelines with a verdict (success, failure or error). */
    readonly finished: number;
    readonly failed: number;
    /** Cancellations recorded as failures: no verdict, so outside the above. */
    readonly canceled: number;
    readonly failedShare: number | null;
    readonly endToEnd: Spread;
    /** Pipeline created to the verify workflow starting on an agent. */
    readonly agentWait: Spread;
    /** Verify's pod created to its container started. */
    readonly kueueGate: Spread;
    /** The rest of the pipeline: end to end less agent wait and gate. */
    readonly run: Spread;
  };
  readonly main: {
    readonly finished: number;
    readonly canceled: number;
    readonly endToEnd: Spread;
  };
};

/**
 * The verify pods that belong to one pipeline. A pod carries only its commit,
 * so two pipelines on one commit (a restart) are told apart by creation time:
 * a pod belongs to the latest same-commit pipeline created before it.
 */
function verifyPodsOf(
  pipeline: WoodpeckerPipeline,
  siblings: readonly WoodpeckerPipeline[],
  pods: readonly VerifyPod[],
  now: number,
): VerifyPod[] {
  const from = pipeline.created ?? 0;
  const to =
    pipeline.finished === undefined || pipeline.finished === 0
      ? now
      : pipeline.finished;
  return pods.filter(
    (pod) =>
      pod.commit === pipeline.commit &&
      pod.createdAt >= from - 5 &&
      pod.createdAt <= to &&
      !siblings.some(
        (other) =>
          other.number !== pipeline.number &&
          other.commit === pipeline.commit &&
          (other.created ?? 0) > from &&
          (other.created ?? 0) <= pod.createdAt + 5,
      ),
  );
}

/** Ready-PR and main-push latency, and the ready-PR failure share. */
export function pipelineScorecard(
  pipelines: readonly WoodpeckerPipeline[],
  pods: readonly VerifyPod[],
  since: number,
  until: number,
): PipelineScorecard {
  const byNumber = new Map(
    pipelines.map((pipeline) => [pipeline.number, pipeline]),
  );
  // The report's records classify pipelines and time workflows; the per-step
  // log reads that `timings` adds are separate and are not made here.
  const { records } = latencyReport(pipelines, since, until);
  const canceled = new Set(
    pipelines
      .filter((pipeline) => isCanceledPipeline(pipeline))
      .map((pipeline) => pipeline.number),
  );
  const verdicts = records.filter(
    (record) =>
      VERDICT_STATUSES.has(record.status) && !canceled.has(record.pipeline),
  );
  const canceledRecords = records.filter((record) =>
    canceled.has(record.pipeline),
  );
  const ready = verdicts.filter((record) => record.kind === "ready-pr");
  const waits = ready.map((record) => {
    const pipeline = byNumber.get(record.pipeline);
    const started = record.workflows.find(
      (workflow) => workflow.name === "verify",
    )?.startDelaySeconds;
    const matched =
      pipeline === undefined
        ? []
        : verifyPodsOf(pipeline, pipelines, pods, until);
    const agent = started ?? null;
    const gate =
      matched.length === 0
        ? null
        : matched.reduce((sum, pod) => sum + pod.gateSeconds, 0);
    const elapsed = record.elapsedSeconds;
    return {
      elapsed,
      agent,
      gate,
      run:
        elapsed === null || agent === null || gate === null
          ? null
          : Math.max(0, elapsed - agent - gate),
    };
  });
  const failed = ready.filter((record) => record.status !== "success").length;
  const main = verdicts.filter(
    (record) => record.kind === "main" && record.event === "push",
  );
  return {
    readyPr: {
      finished: ready.length,
      failed,
      canceled: canceledRecords.filter((record) => record.kind === "ready-pr")
        .length,
      failedShare: ready.length === 0 ? null : failed / ready.length,
      endToEnd: spread(waits.map((wait) => wait.elapsed)),
      agentWait: spread(waits.map((wait) => wait.agent)),
      kueueGate: spread(waits.map((wait) => wait.gate)),
      run: spread(waits.map((wait) => wait.run)),
    },
    main: {
      finished: main.length,
      canceled: canceledRecords.filter(
        (record) => record.kind === "main" && record.event === "push",
      ).length,
      endToEnd: spread(main.map((record) => record.elapsedSeconds)),
    },
  };
}

const VERIFY_PODS =
  'kube_pod_labels{namespace="woodpecker-ci", label_ci_sjer_red_step_key="verify"}';

function windowMinutes(since: number, until: number): string {
  return `${String(Math.ceil((until - since) / 60))}m`;
}

async function verifyPodSamples(
  since: number,
  until: number,
  signal?: AbortSignal,
): Promise<VerifyPod[]> {
  // One-minute steps so a short-lived pod is still sampled while it exists.
  const window = `[${windowMinutes(since, until)}:1m]`;
  const [gates, created] = await Promise.all([
    metric(
      `max_over_time(((kube_pod_container_state_started{namespace="woodpecker-ci"} - on (namespace, pod) group_left () kube_pod_created{namespace="woodpecker-ci"}) * on (namespace, pod) group_left (label_ci_sjer_red_commit) ${VERIFY_PODS})${window})`,
      signal,
    ),
    metric(
      `max_over_time((kube_pod_created{namespace="woodpecker-ci"} * on (namespace, pod) group_left (label_ci_sjer_red_commit) ${VERIFY_PODS})${window})`,
      signal,
    ),
  ]);
  return verifyPods(gates, created);
}

export type Scorecard = {
  readonly schemaVersion: 2;
  readonly window: { readonly since: string; readonly until: string };
  readonly pipelines: number;
  readonly latency: LoadSection<
    PipelineScorecard & {
      /** Why no pod start times joined the pipelines; null when they did. */
      readonly gateError: string | null;
    }
  >;
  readonly queue: LoadSection<{
    readonly pending: number;
    readonly running: number;
    readonly waitingOnDependencies: number;
    readonly workers: number;
  }>;
  readonly writes: LoadSection<WritesScorecard>;
  readonly trains: LoadSection<TrainScorecard>;
  readonly images: LoadSection<ImagesScorecard>;
  readonly incidents: LoadSection<IncidentScorecard>;
};

/**
 * One view of the CI program's targets. Each section reads independently, so
 * an unavailable source is reported in place and the others still print.
 */
export async function ciScorecard(
  config: WoodpeckerConfig,
  since: number,
  until: number,
  signal?: AbortSignal,
): Promise<Scorecard> {
  const secrets = [config.token];
  const pipelines = await pipelineHistory(config, since, until, signal);
  const window = { since, until };
  const hubSignal = signal ?? AbortSignal.timeout(110_000);
  const [latency, queue, writes, trains, images, incidents] = await Promise.all(
    [
      section(async () => {
        // Pipeline timings stand without the pod metrics; only the gate split needs them.
        let pods: VerifyPod[] = [];
        let gateError: string | null = null;
        try {
          pods = await verifyPodSamples(since, until, signal);
        } catch (error) {
          gateError = error instanceof Error ? error.message : String(error);
        }
        return {
          ...pipelineScorecard(pipelines, pods, since, until),
          gateError,
        };
      }, secrets),
      section(async () => {
        const info = await woodpeckerQueue(config, signal);
        return {
          pending: info.stats.pending_count,
          running: info.stats.running_count,
          waitingOnDependencies: info.stats.waiting_on_deps_count,
          workers: info.stats.worker_count,
        };
      }, secrets),
      section(() => poolWrites(signal), secrets),
      section(() => readTrains(pipelines, window, hubSignal), secrets),
      section(() => Promise.resolve(pipelines).then(imagesScorecard), secrets),
      section(() => readIncidents(window), secrets),
    ],
  );
  return {
    schemaVersion: 2,
    window: {
      since: new Date(since * 1000).toISOString(),
      until: new Date(until * 1000).toISOString(),
    },
    pipelines: pipelines.length,
    latency,
    queue,
    writes,
    trains,
    images,
    incidents,
  };
}

function sectionLines<T>(
  name: string,
  result: LoadSection<T>,
  format: (data: T) => string[],
): string[] {
  return result.available
    ? format(result.data)
    : [`${name} unavailable: ${result.error}`];
}

export function formatScorecard(report: Scorecard): string {
  const lines = [
    `CI scorecard: ${report.window.since} — ${report.window.until} (${String(report.pipelines)} pipelines)`,
    "",
  ];
  if (report.latency.available) {
    const { readyPr, main } = report.latency.data;
    lines.push(
      `Ready-PR pipelines with a verdict (success, failure, error): ${String(readyPr.finished)}`,
      spreadLine("end to end", readyPr.endToEnd),
      spreadLine("  agent wait", readyPr.agentWait),
      spreadLine("  Kueue gate", readyPr.kueueGate),
      ...(report.latency.data.gateError === null
        ? []
        : [`    gate unavailable: ${report.latency.data.gateError}`]),
      spreadLine("  run", readyPr.run),
      `  failed         ${
        readyPr.failedShare === null
          ? "-"
          : `${(readyPr.failedShare * 100).toFixed(0)}%`
      } (${String(readyPr.failed)} of ${String(readyPr.finished)})`,
      `  canceled       ${String(readyPr.canceled)} recorded as failures, not counted above`,
      "",
      `Main pushes with a verdict: ${String(main.finished)}`,
      spreadLine("end to end", main.endToEnd),
      `  canceled       ${String(main.canceled)} recorded as failures, not counted above`,
    );
  } else lines.push(`Latency unavailable: ${report.latency.error}`);
  lines.push(
    "",
    ...sectionLines("Images wait", report.images, formatImages),
    "",
    ...sectionLines("Merge Trains", report.trains, formatTrains),
    "",
    ...sectionLines("Incidents", report.incidents, formatIncidents),
    "",
  );
  lines.push(
    report.queue.available
      ? `Woodpecker now: ${String(report.queue.data.pending)} pending, ${String(report.queue.data.running)} running, ${String(report.queue.data.waitingOnDependencies)} waiting on dependencies; ${String(report.queue.data.workers)} worker(s)`
      : `Woodpecker queue unavailable: ${report.queue.error}`,
  );
  lines.push("");
  lines.push(...sectionLines("Pool writes", report.writes, formatWrites));
  return lines.join("\n");
}
