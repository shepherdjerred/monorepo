import { createHash } from "node:crypto";
import * as Sentry from "@sentry/bun";
import type { ContainerFault } from "@shepherdjerred/ops-clients/kubernetes-container-faults.ts";
import type { KubernetesClient } from "@shepherdjerred/ops-clients/kubernetes.ts";
import { inClusterKubernetes } from "#activities/ops/sources/in-cluster-kubernetes.ts";
import { withoutActivityTags } from "#observability/activity-errors.ts";

const FIRST_PARTY_IMAGE = /^docker\.io\/shepherdjerred\/(?!ci-)/u;
/** Errors drops a repeated event ID only while it still keeps the event. */
const REPORT_WINDOW_MS = 60 * 60 * 1000;

const DESCRIPTIONS: Readonly<Record<string, string>> = {
  OOMKilled: "ran out of memory",
  Killed: "was killed",
  CrashedBySignal: "crashed",
  InitFailed: "failed to initialize",
  CrashLoopBackOff: "keeps crashing",
};

class ContainerFaultError extends Error {
  override readonly name = "ContainerFault";

  constructor(fault: ContainerFault) {
    const outcome = DESCRIPTIONS[fault.reason] ?? `is stuck: ${fault.reason}`;
    const detail = fault.message === undefined ? "" : `\n${fault.message}`;
    super(`${fault.namespace}/${fault.container} ${outcome}${detail}`);
    // The watcher's own stack says nothing about the container.
    this.stack = `${this.name}: ${this.message}`;
  }
}

function report(fault: ContainerFault): void {
  const { podUid, namespace, pod, container, image, reason } = fault;
  Sentry.captureException(new ContainerFaultError(fault), {
    event_id: createHash("sha256")
      .update(
        [
          "container-fault",
          podUid,
          container,
          reason,
          fault.finishedAt ?? "waiting",
        ].join("\0"),
      )
      .digest("hex")
      .slice(0, 32),
    captureContext: {
      level: "error",
      tags: {
        component: "container-fault-watch",
        operation: reason,
        namespace,
        pod,
        container,
        image,
        restarts: fault.restarts,
        exitCode: fault.exitCode,
      },
      fingerprint: ["container-fault", namespace, container, reason],
    },
  });
}

/**
 * Report first-party containers that died without a chance to report it
 * themselves. Upstream software and CI steps are left out: those have alerts
 * and Tracker issues.
 */
export async function reportContainerFaultsOnce(
  kubernetes: Pick<KubernetesClient, "listContainerFaults">,
  now: Date,
): Promise<{ reported: number }> {
  const faults = await kubernetes.listContainerFaults();
  const reportable = faults.filter(
    ({ image, finishedAt }) =>
      FIRST_PARTY_IMAGE.test(image) &&
      (finishedAt === undefined ||
        now.getTime() - Date.parse(finishedAt) <= REPORT_WINDOW_MS),
  );
  withoutActivityTags(() => {
    for (const fault of reportable) report(fault);
  });
  if (reportable.length > 0) await Sentry.flush(2000);
  return { reported: reportable.length };
}

export const containerFaultActivities = {
  async reportContainerFaults(): Promise<{ reported: number }> {
    return await reportContainerFaultsOnce(inClusterKubernetes(), new Date());
  },
};
