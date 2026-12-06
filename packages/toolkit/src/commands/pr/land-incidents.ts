import { isOpenStatus } from "@shepherdjerred/incidents/contract";
import type { MainPolicy, Snapshot, Verdict } from "#lib/ci/readiness.ts";
import { sanitizeText } from "#lib/ci/redaction.ts";
import type { PrLandReceiptContext } from "#lib/ci/stale-base/receipts.ts";
import { timeoutResult, type WaitResult } from "#lib/ci/wait/wait.ts";
import {
  hubBaseUrl,
  incidentActor,
  incidentsApi,
} from "#lib/incidents/client.ts";
import { commandStateText } from "#lib/incidents/guidance.ts";
import { mainCiIncident } from "#lib/incidents/main-ci.ts";
import { buildIncidentRuntime } from "#lib/incidents/runtime.ts";
import {
  waitForIncident,
  type WaitResult as IncidentWaitResult,
} from "#lib/incidents/wait.ts";
import { loadToolkitConfig } from "#lib/toolkit-config.ts";
import { sessionActor } from "#lib/tracker/context.ts";

export type MainIncidentWaitOptions = {
  readonly timeoutMs?: number | undefined;
  readonly signal: AbortSignal;
};

export type WaitForMainIncident = (
  options: MainIncidentWaitOptions,
) => Promise<IncidentWaitResult>;

export type RedMainAuthorizationResult =
  | { readonly authorized: true; readonly incidentId: string }
  | {
      readonly authorized: false;
      readonly incidentId: string | null;
      readonly detail?: string | undefined;
    };

export type CheckRedMainAuthorization = (options: {
  readonly incidentRef?: string | undefined;
  readonly signal: AbortSignal;
}) => Promise<RedMainAuthorizationResult>;

export async function defaultWaitForMainIncident(
  options: MainIncidentWaitOptions,
): Promise<IncidentWaitResult> {
  const runtime = await buildIncidentRuntime({ signal: options.signal });
  return waitForIncident(
    { ...runtime, actor: await runtime.actor() },
    {
      system: "main-ci",
      spawn: true,
      timeoutMs: options.timeoutMs,
      signal: options.signal,
    },
  );
}

async function verifyExplicitIncidentCommander(
  url: string,
  incidentRef: string,
  actor: ReturnType<typeof incidentActor>,
): Promise<RedMainAuthorizationResult> {
  const api = incidentsApi(url);
  const detail = await api.byRef(incidentRef);
  if (!isOpenStatus(detail.status)) {
    return {
      authorized: false,
      incidentId: detail.identifier,
      detail: `${detail.identifier} is ${detail.status}, not open.`,
    };
  }
  const checked = await api.check({ actor });
  const entry = checked.incidents.find(
    (item) => item.incident.id === detail.id,
  );
  if (entry?.relation.commander === true) {
    return { authorized: true, incidentId: entry.incident.identifier };
  }
  return {
    authorized: false,
    incidentId: detail.identifier,
    detail: `Current session actor (${actor.key}) is not the active commander of ${detail.identifier} (${commandStateText(detail)}).`,
  };
}

export async function defaultCheckRedMainAuthorization(options: {
  readonly incidentRef?: string | undefined;
  readonly signal: AbortSignal;
}): Promise<RedMainAuthorizationResult> {
  options.signal.throwIfAborted();
  try {
    const config = await loadToolkitConfig();
    const actor = incidentActor(await sessionActor({}, config));
    const url = hubBaseUrl(await config.value("opsDashboardUrl"));
    if (options.incidentRef !== undefined) {
      return await verifyExplicitIncidentCommander(
        url,
        options.incidentRef,
        actor,
      );
    }
    const report = await mainCiIncident({ baseUrl: url, actor });
    if (!report.available) {
      return {
        authorized: false,
        incidentId: null,
        detail: report.warning,
      };
    }
    if (report.incident === null) {
      return {
        authorized: false,
        incidentId: null,
        detail: "No open main-ci incident exists.",
      };
    }
    if (report.relation?.commander === true) {
      return { authorized: true, incidentId: report.incident.identifier };
    }
    const owner =
      report.incident.commander === null
        ? report.incident.commandState
        : `${report.incident.commandState}, commander: ${report.incident.commander}`;
    return {
      authorized: false,
      incidentId: report.incident.identifier,
      detail: `Current session actor (${actor.key}) is not the active commander of ${report.incident.identifier} (${owner}).`,
    };
  } catch (error) {
    return {
      authorized: false,
      incidentId: options.incidentRef ?? null,
      detail: `Unable to verify main-ci incident commandership: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

export function redMainIncidentVerdict(
  prNumber: number,
  incidentWait: Extract<
    IncidentWaitResult,
    { outcome: "suspect" | "commander" }
  >,
): Verdict {
  const { incident } = incidentWait;
  if (incidentWait.outcome === "suspect") {
    return {
      outcome: "main_red",
      reasons: [
        `PR #${String(prNumber)} is ready, but main is red and you likely caused ${incident.identifier} (${incident.title}); take command and fix main before landing.`,
      ],
      commands: [
        `toolkit incident take ${incident.identifier}`,
        `toolkit incident view ${incident.identifier}`,
      ],
    };
  }
  const detail =
    incidentWait.via === "took"
      ? `PR #${String(prNumber)} is ready, but main is red and you took command of ${incident.identifier} (${incident.title}) after takeover grace expired; fix main and resolve the incident.`
      : `PR #${String(prNumber)} is ready, but main is red and you are commander of ${incident.identifier} (${incident.title}); fix main or pass --allow-red-main --incident ${incident.identifier} if this PR fixes main.`;
  return {
    outcome: "main_red",
    reasons: [detail],
    commands: [
      `toolkit incident view ${incident.identifier}`,
      `toolkit incident update ${incident.identifier} --body "<progress>"`,
      `toolkit pr land ${String(prNumber)} --allow-red-main --incident ${incident.identifier}`,
    ],
  };
}

export function unauthorizedRedMainVerdict(
  prNumber: number,
  auth: Extract<RedMainAuthorizationResult, { authorized: false }>,
): Verdict {
  return {
    outcome: "main_red",
    reasons: [
      `--allow-red-main requires active main-ci incident commandership; run plain 'toolkit pr land ${String(prNumber)}' to auto-join incident wait and merge once main recovers, or take command of the main-ci incident if this PR fixes main`,
      ...(auth.detail === undefined ? [] : [auth.detail]),
    ],
    commands: [
      "toolkit incident check --system main-ci",
      `toolkit pr land ${String(prNumber)}`,
    ],
  };
}

export type ResolvedRedMainPolicy = {
  readonly allowRedMain: boolean;
  readonly forceAllowRedMain: boolean;
  readonly forceReason: string | undefined;
  readonly incidentRef: string | undefined;
};

export function resolveRedMainPolicy(options: {
  readonly allowRedMain: boolean;
  readonly forceAllowRedMain?: boolean | undefined;
  readonly reason?: string | undefined;
  readonly incident?: string | undefined;
}): ResolvedRedMainPolicy {
  const forceAllowRedMain = options.forceAllowRedMain === true;
  const trimmedReason = options.reason?.trim();
  if (
    forceAllowRedMain &&
    (trimmedReason === undefined || trimmedReason.length === 0)
  ) {
    throw new Error("--force-allow-red-main requires a non-empty --reason");
  }
  const trimmedIncident = options.incident?.trim();
  return {
    allowRedMain: options.allowRedMain || forceAllowRedMain,
    forceAllowRedMain,
    forceReason: trimmedReason,
    incidentRef:
      trimmedIncident !== undefined && trimmedIncident.length > 0
        ? trimmedIncident
        : undefined,
  };
}

export async function authorizeRedMainMerge(options: {
  readonly prNumber: number;
  readonly policy: ResolvedRedMainPolicy;
  readonly ready: Snapshot;
  readonly check: CheckRedMainAuthorization;
  readonly signal: AbortSignal;
}): Promise<{
  readonly blocker: Verdict | null;
  readonly receiptContext: PrLandReceiptContext;
}> {
  const { prNumber, policy, ready, check, signal } = options;
  const baseContext: PrLandReceiptContext = {
    allowRedMain: policy.allowRedMain,
    forcedRedMain: false,
    incidentId: policy.incidentRef ?? null,
    mainState: ready.main.state,
  };
  if (!policy.allowRedMain || ready.main.state !== "red") {
    return { blocker: null, receiptContext: baseContext };
  }
  if (policy.forceAllowRedMain) {
    return {
      blocker: null,
      receiptContext: {
        ...baseContext,
        forcedRedMain: true,
        forceReason: policy.forceReason,
      },
    };
  }
  const auth = await check({ incidentRef: policy.incidentRef, signal });
  if (!auth.authorized) {
    return {
      blocker: unauthorizedRedMainVerdict(prNumber, auth),
      receiptContext: { ...baseContext, incidentId: auth.incidentId },
    };
  }
  return {
    blocker: null,
    receiptContext: { ...baseContext, incidentId: auth.incidentId },
  };
}

export type MainRedFollowUp =
  | { readonly action: "retry"; readonly nextMainPolicy: MainPolicy }
  | { readonly action: "stop"; readonly result: WaitResult };

export async function handleRedMainWait(options: {
  readonly prNumber: number;
  readonly result: WaitResult;
  readonly ready: Snapshot;
  readonly deadline: number | null;
  readonly started: number;
  readonly signal: AbortSignal;
  readonly secrets?: readonly string[] | undefined;
  readonly waitForMainIncident?: WaitForMainIncident | undefined;
}): Promise<MainRedFollowUp> {
  const {
    prNumber,
    result,
    ready,
    deadline,
    started,
    signal,
    secrets,
    waitForMainIncident,
  } = options;
  if (waitForMainIncident === undefined) {
    return { action: "retry", nextMainPolicy: "require" };
  }
  const remainingMs =
    deadline === null ? undefined : Math.max(0, deadline - Date.now());
  if (deadline !== null && remainingMs === 0) {
    return { action: "stop", result: timeoutResult(ready, started) };
  }
  console.error(
    `PR #${String(prNumber)} is ready, but main is red; joining main-ci incident wait (auto-dispatch enabled) until main recovers.`,
  );
  let incidentWait: IncidentWaitResult;
  try {
    incidentWait = await waitForMainIncident({
      timeoutMs: remainingMs,
      signal,
    });
  } catch (error) {
    if (signal.aborted) throw error;
    const detail = sanitizeText(
      error instanceof Error ? error.message : String(error),
      secrets ?? [],
    );
    console.error(
      `Warning: Hub Incidents is unreachable (${detail}); falling back to waiting on main CI directly.`,
    );
    return { action: "retry", nextMainPolicy: "require" };
  }
  switch (incidentWait.outcome) {
    case "resolved":
      return { action: "retry", nextMainPolicy: "report" };
    case "nothing-open":
      return { action: "retry", nextMainPolicy: "require" };
    case "suspect":
    case "commander":
      return {
        action: "stop",
        result: {
          ...result,
          verdict: redMainIncidentVerdict(prNumber, incidentWait),
        },
      };
    case "timeout":
    case "canceled":
      signal.throwIfAborted();
      return { action: "stop", result: timeoutResult(ready, started) };
  }
}
