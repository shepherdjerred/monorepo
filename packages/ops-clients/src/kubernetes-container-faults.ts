import { z } from "zod";

const TerminatedSchema = z.object({
  reason: z.string().optional(),
  exitCode: z.number().int(),
  message: z.string().optional(),
  finishedAt: z.string().nullable().optional(),
});

const StateSchema = z.object({
  waiting: z
    .object({ reason: z.string().optional(), message: z.string().optional() })
    .optional(),
  terminated: TerminatedSchema.optional(),
});

const StatusSchema = z.object({
  name: z.string(),
  restartCount: z.number().int().nonnegative(),
  state: StateSchema.default({}),
  lastState: StateSchema.default({}),
});

const ContainerSchema = z.object({ name: z.string(), image: z.string() });

export const FaultPodSchema = z.object({
  metadata: z.object({
    uid: z.string(),
    name: z.string(),
    namespace: z.string(),
  }),
  spec: z.object({
    containers: z.array(ContainerSchema),
    initContainers: z.array(ContainerSchema).default([]),
  }),
  status: z.object({
    containerStatuses: z.array(StatusSchema).default([]),
    initContainerStatuses: z.array(StatusSchema).default([]),
  }),
});

/** A container that stopped in a way its own process could not report. */
export type ContainerFault = {
  readonly podUid: string;
  readonly namespace: string;
  readonly pod: string;
  readonly container: string;
  readonly image: string;
  readonly restarts: number;
  readonly reason: string;
  readonly message: string | undefined;
  readonly exitCode: number | undefined;
  /** When it stopped, or `undefined` while it is stuck waiting. */
  readonly finishedAt: string | undefined;
};

/** Waiting reasons that do not end on their own. */
const STUCK_REASONS: ReadonlySet<string> = new Set([
  "CrashLoopBackOff",
  "ImagePullBackOff",
  "CreateContainerConfigError",
  "CreateContainerError",
  "InvalidImageName",
  "RunContainerError",
]);

/** 128 plus the signal: illegal instruction, abort, bus error, FPE, segfault. */
const CRASH_SIGNALS: ReadonlySet<number> = new Set([132, 134, 135, 136, 139]);
const KILLED = 137;

function terminationReason(
  terminated: z.infer<typeof TerminatedSchema>,
  isInit: boolean,
): string | undefined {
  if (terminated.reason === "OOMKilled") return "OOMKilled";
  // A node restart ends every container with "Unknown" and 255.
  if (terminated.reason === "Unknown") return undefined;
  if (terminated.exitCode === KILLED) return "Killed";
  if (CRASH_SIGNALS.has(terminated.exitCode)) return "CrashedBySignal";
  return isInit && terminated.exitCode !== 0 ? "InitFailed" : undefined;
}

export function containerFaults(
  pod: z.infer<typeof FaultPodSchema>,
): ContainerFault[] {
  const { metadata, spec, status } = pod;
  const images = new Map(
    [...spec.initContainers, ...spec.containers].map(({ name, image }) => [
      name,
      image,
    ]),
  );
  const faultsOf = (
    container: z.infer<typeof StatusSchema>,
    isInit: boolean,
  ): ContainerFault[] => {
    const identity = {
      podUid: metadata.uid,
      namespace: metadata.namespace,
      pod: metadata.name,
      container: container.name,
      image: images.get(container.name) ?? "",
      restarts: container.restartCount,
    };
    const faults: ContainerFault[] = [];
    const { waiting } = container.state;
    if (waiting?.reason !== undefined && STUCK_REASONS.has(waiting.reason)) {
      faults.push({
        ...identity,
        reason: waiting.reason,
        message: waiting.message,
        exitCode: container.lastState.terminated?.exitCode,
        finishedAt: undefined,
      });
    }
    const terminated =
      container.state.terminated ?? container.lastState.terminated;
    const reason =
      terminated === undefined
        ? undefined
        : terminationReason(terminated, isInit);
    if (terminated !== undefined && reason !== undefined) {
      faults.push({
        ...identity,
        reason,
        message: terminated.message,
        exitCode: terminated.exitCode,
        finishedAt: terminated.finishedAt ?? undefined,
      });
    }
    return faults;
  };
  return [
    ...status.initContainerStatuses.flatMap((item) => faultsOf(item, true)),
    ...status.containerStatuses.flatMap((item) => faultsOf(item, false)),
  ];
}
