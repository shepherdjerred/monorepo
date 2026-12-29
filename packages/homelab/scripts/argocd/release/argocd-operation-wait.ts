import {
  applicationLifecycle,
  getApplication,
  getApplicationManifests,
  getApplicationWithin,
  serverUrl,
} from "#scripts/argocd/argocd-application-read.ts";
import { operationInspector } from "./argocd-operation-state.ts";
import { argocdSchemas } from "./argocd-schemas.ts";

type ExpectedSyncResultIdentities = {
  readonly desired: ReadonlySet<string>;
  readonly pruned: ReadonlySet<string>;
  readonly selective?: boolean;
};
type OperationObservation = ReturnType<
  typeof operationInspector.observeOperation
>;

const TIMED_OUT_OPERATION_CLEAR_TIMEOUT_S = 60;

type TerminationRequest =
  | { readonly ok: true }
  | { readonly detail: string; readonly ok: false };

type WaitForIdentifiedOperationOptions = {
  readonly appName: string;
  readonly expectedResourceIdentities: ExpectedSyncResultIdentities | undefined;
  readonly operationId: string;
  readonly requestId: string;
  readonly revision: string | undefined;
  readonly releasePhase: "stage" | "batch" | "prune" | "child" | undefined;
  readonly terminateAfterApplied: boolean;
  readonly timeoutSeconds: number;
  readonly token: string;
};

type ClearOperationOptions = {
  readonly appName: string;
  readonly token: string;
  readonly requestId: string;
  readonly revision: string | undefined;
  readonly operationId: string | null;
  readonly startedAt: string | undefined;
  readonly timeoutSeconds: number;
  readonly reissueTermination?: () => Promise<TerminationRequest>;
};

const { requestOperationTermination } = applicationLifecycle;
const { reissueTerminationWhileRunning } = argocdSchemas;

async function waitForOperationToClear(
  options: ClearOperationOptions,
): Promise<void> {
  const {
    appName,
    token,
    requestId,
    revision,
    operationId,
    startedAt,
    timeoutSeconds,
    reissueTermination,
  } = options;
  const deadline = Date.now() + timeoutSeconds * 1000;
  let lastTerminationRejection: string | undefined;
  while (Date.now() < deadline) {
    const current = operationInspector.observeOperation(
      await getApplicationWithin(appName, token, deadline),
    );
    operationInspector.assertMatchingRevision(
      current,
      requestId,
      revision,
      appName,
    );
    operationInspector.assertMatchingLiveRevision(
      current,
      requestId,
      revision,
      appName,
    );
    const isExpectedLiveOperation = operationInspector.liveOperationMatches(
      current,
      { requestId, revision, operationId },
    );
    if (!isExpectedLiveOperation && current.hasLiveOperation) {
      throw new Error(
        `${appName} operation changed to ${operationInspector.liveOperationDescription(current)} while waiting for request ${requestId} to clear`,
      );
    }
    if (!current.hasLiveOperation) {
      if (operationInspector.operationStartedAfter(current, startedAt)) {
        throw new Error(
          `${appName} operation changed to ${operationInspector.operationDescription(current)} while waiting for request ${requestId} to clear`,
        );
      }
      return;
    }
    lastTerminationRejection = await reissueTerminationWhileRunning(
      reissueTermination,
      current.phase,
      lastTerminationRejection,
    );
    await argocdSchemas.sleepUntilNextOperationPoll(
      deadline,
      deadline - timeoutSeconds * 1000,
    );
  }
  const suffix =
    lastTerminationRejection === undefined
      ? ""
      : `; last termination request was rejected: ${lastTerminationRejection}`;
  throw new Error(
    `Timeout: ${appName} operation for request ${requestId} did not clear within ${timeoutSeconds.toString()}s${suffix}`,
  );
}

async function terminateAppliedOperation(
  options: Omit<ClearOperationOptions, "reissueTermination"> & {
    readonly revision: string;
  },
): Promise<void> {
  const { appName, token } = options;
  const requested = await requestOperationTermination(appName, token);
  if (!requested.ok) {
    throw new Error(`Async sync termination failed: ${requested.detail}`);
  }
  console.log(`terminated applied sync operation: ${appName}`);
  await waitForOperationToClear({
    ...options,
    reissueTermination: async () => {
      const reissued = await requestOperationTermination(appName, token);
      if (reissued.ok) {
        console.log(
          `re-requested termination of applied sync operation: ${appName}`,
        );
      }
      return reissued;
    },
  });
}

async function terminateTimedOutChildOperation(
  options: WaitForIdentifiedOperationOptions,
): Promise<string> {
  const {
    appName,
    operationId,
    releasePhase,
    requestId,
    revision,
    timeoutSeconds,
    token,
  } = options;
  if (appName === "apps") return "";
  try {
    const current = operationInspector.observeOperation(
      await getApplication(appName, token),
    );
    if (
      current.phase !== "Running" ||
      !operationInspector.liveOperationMatches(current, {
        requestId,
        revision,
        operationId,
        releasePhase,
      })
    ) {
      return "";
    }
    const requested = await requestOperationTermination(appName, token);
    if (!requested.ok)
      return `; orphan operation termination failed: ${requested.detail}`;
    console.log(`terminated timed-out sync operation: ${appName}`);
    await waitForOperationToClear({
      appName,
      token,
      requestId,
      revision,
      operationId,
      startedAt: current.startedAt,
      timeoutSeconds: Math.min(
        TIMED_OUT_OPERATION_CLEAR_TIMEOUT_S,
        Math.max(timeoutSeconds, 1),
      ),
      reissueTermination: () => requestOperationTermination(appName, token),
    });
    return "";
  } catch (error: unknown) {
    const detail = error instanceof Error ? error.message : String(error);
    return `; orphan operation cleanup failed: ${detail}`;
  }
}

async function handleExpectedOperationPhase(
  current: OperationObservation,
  isExpectedLiveOperation: boolean,
  options: WaitForIdentifiedOperationOptions,
): Promise<boolean> {
  const {
    appName,
    expectedResourceIdentities,
    operationId,
    requestId,
    revision,
    terminateAfterApplied,
    timeoutSeconds,
    token,
  } = options;
  if (current.phase === "Succeeded") {
    operationInspector.assertSucceededSyncResultApplied({
      appName,
      expectedResourceIdentities,
      revision,
      state: current.state,
    });
    if (current.hasLiveOperation) {
      await waitForOperationToClear({
        appName,
        token,
        requestId,
        revision,
        operationId,
        startedAt: current.startedAt,
        timeoutSeconds,
      });
    }
    console.log(`synced: ${appName}`);
    return true;
  }
  if (current.phase === "Failed" || current.phase === "Error") {
    const message = current.state["message"];
    throw new Error(
      `Sync operation ${current.phase} for ${appName}: ${typeof message === "string" ? message.slice(0, 1024) : ""}`,
    );
  }
  if (current.phase === "Terminating") {
    throw new Error(
      `Sync operation for ${appName} entered Terminating before this command finalized it`,
    );
  }
  if (
    terminateAfterApplied &&
    revision !== undefined &&
    isExpectedLiveOperation &&
    current.phase === "Running" &&
    operationInspector.syncResultApplied(
      current.state,
      revision,
      expectedResourceIdentities,
    )
  ) {
    await terminateAppliedOperation({
      appName,
      token,
      requestId,
      revision,
      operationId,
      startedAt: current.startedAt,
      timeoutSeconds,
    });
    return true;
  }
  return false;
}

async function waitForIdentifiedOperation(
  options: WaitForIdentifiedOperationOptions,
): Promise<void> {
  const {
    appName,
    operationId,
    requestId,
    revision,
    releasePhase,
    timeoutSeconds,
    token,
  } = options;
  const deadline = Date.now() + timeoutSeconds * 1000;
  let exactOperationSeen = false;
  while (Date.now() < deadline) {
    const current = operationInspector.observeOperation(
      await getApplicationWithin(appName, token, deadline),
    );
    operationInspector.assertMatchingRevision(
      current,
      requestId,
      revision,
      appName,
    );
    operationInspector.assertMatchingLiveRevision(
      current,
      requestId,
      revision,
      appName,
    );
    const filter = { requestId, revision, operationId, releasePhase };
    const isExpected = operationInspector.operationMatches(current, filter);
    const isExpectedLive = operationInspector.liveOperationMatches(
      current,
      filter,
    );
    if (!isExpectedLive && current.hasLiveOperation) {
      throw new Error(
        `Active ${appName} operation changed to ${operationInspector.liveOperationDescription(current)} while waiting for request ${requestId}`,
      );
    }
    if (!exactOperationSeen && isExpected) exactOperationSeen = true;
    const elapsed = Math.floor(
      (timeoutSeconds * 1000 - (deadline - Date.now())) / 1000,
    );
    console.log(
      `Operation: ${current.phase || "(pending)"}${exactOperationSeen && isExpected ? "" : " [previous op]"} (${elapsed.toString()}/${timeoutSeconds.toString()}s)`,
    );
    if (
      exactOperationSeen &&
      isExpected &&
      (await handleExpectedOperationPhase(current, isExpectedLive, options))
    ) {
      return;
    }
    await argocdSchemas.sleepUntilNextOperationPoll(
      deadline,
      deadline - timeoutSeconds * 1000,
    );
  }
  const cleanupSuffix = await terminateTimedOutChildOperation(options);
  throw new Error(
    `Timeout: sync operation for ${appName} did not complete within ${timeoutSeconds.toString()}s${cleanupSuffix}`,
  );
}

async function handleLiveFinalizePhase(
  context: {
    readonly appName: string;
    readonly exactRevision: string;
    readonly exactRequestId: string;
    readonly timeoutSeconds: number;
    readonly token: string;
  },
  current: {
    readonly phase: string;
    readonly startedAt: string | undefined;
  },
  liveOperationId: string | null,
  applied: boolean,
): Promise<boolean> {
  const { appName, exactRevision, exactRequestId, timeoutSeconds, token } =
    context;
  if (current.phase === "Terminating") {
    if (!applied) {
      throw new Error(
        `Matching ${appName} operation entered Terminating before its result was fully applied`,
      );
    }
    await waitForOperationToClear({
      appName,
      token,
      requestId: exactRequestId,
      revision: exactRevision,
      operationId: liveOperationId,
      startedAt: current.startedAt,
      timeoutSeconds,
    });
    return true;
  }
  if (applied && current.phase === "Running") {
    await terminateAppliedOperation({
      appName,
      token,
      requestId: exactRequestId,
      revision: exactRevision,
      operationId: liveOperationId,
      startedAt: current.startedAt,
      timeoutSeconds,
    });
    return true;
  }
  return false;
}

export const operationWait = {
  requestOperationTermination,
  waitForIdentifiedOperation,
  waitForOperationToClear,
  terminateAppliedOperation,
  handleLiveFinalizePhase,
  operationInspector,
  argocdSchemas,
  getApplication,
  getApplicationManifests,
  getApplicationWithin,
  serverUrl,
} as const;
