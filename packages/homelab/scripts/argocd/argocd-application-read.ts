/**
 * ArgoCD Application reads. Reads made by a deadline-bounded wait (an operation, its clearing, health or
 * deletion). Such a wait already repeats its read until the deadline, so a read
 * that reached no ArgoCD answer is a missed observation, not a verdict: the
 * Cloudflare tunnel in front of `argocd.sjer.red` answers 502/530 for a few
 * seconds whenever cloudflared reconfigures, which includes the sync of
 * `argocd-tunnel` itself. A one-off read ({@link readOnce}) gets the same
 * treatment for {@link ONE_OFF_READ_WINDOW_MS}, and at least
 * {@link ONE_OFF_READ_ATTEMPTS} attempts, as Delivery's own Argo client does.
 *
 * Only reads are repeated. A 4xx describes the request (token, RBAC, a missing
 * Application) and is never repeated, and every decision is still made from the
 * one answer the read finally returns.
 */

import { requireEnv } from "@shepherdjerred/root-scripts/lib/run.ts";
import { z } from "zod";

const DEFAULT_SERVER_URL = "https://argocd.sjer.red";

const ApplicationBodySchema = z.record(z.string(), z.unknown());

const ManifestResponseSchema = z.object({
  manifests: z.array(z.string()),
});

/** An ArgoCD API read that produced no usable answer. */
export class ArgoReadError extends Error {
  /** HTTP status, or undefined when the request never got an answer. */
  readonly status: number | undefined;

  constructor(
    message: string,
    status: number | undefined,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "ArgoReadError";
    this.status = status;
  }
}

/** Pause between repeated reads inside one wait. */
export const POLLED_READ_RETRY_MS = 2000;

/** How long a one-off read repeats a quickly failing read before giving up. */
export const ONE_OFF_READ_WINDOW_MS = 15_000;

/**
 * Attempts a one-off read always gets, however long each one took. ArgoCD's own
 * Kubernetes calls can hang for 32 seconds before it answers 5xx (INC-147), so
 * a window alone would be spent by the first failure and repeat nothing.
 */
export const ONE_OFF_READ_ATTEMPTS = 3;

/** A transport failure or a 5xx from ArgoCD or the proxy in front of it. */
export function isTransientArgoRead(error: unknown): boolean {
  return (
    error instanceof ArgoReadError &&
    (error.status === undefined || error.status >= 500)
  );
}

export type PolledReadClock = {
  readonly now: () => number;
  readonly sleep: (milliseconds: number) => Promise<void>;
};

const SYSTEM_CLOCK: PolledReadClock = {
  now: () => Date.now(),
  sleep: (milliseconds) =>
    new Promise((resolve) => {
      setTimeout(resolve, milliseconds);
    }),
};

/** Say why a read is repeated, then how long to pause before repeating it. */
function announceRepeat(
  error: ArgoReadError,
  remaining: number,
  attemptsOwed: boolean,
): number {
  const reason =
    error.status === undefined
      ? "no answer"
      : `HTTP ${error.status.toString()}`;
  const allowance = attemptsOwed
    ? "a one-off read is owed another attempt"
    : `${Math.ceil(remaining / 1000).toString()}s left`;
  console.log(
    `ArgoCD read unavailable (${reason}); repeating within the wait (${allowance})`,
  );
  return attemptsOwed
    ? POLLED_READ_RETRY_MS
    : Math.min(POLLED_READ_RETRY_MS, remaining);
}

/**
 * Run `read` until it answers, repeating a transient failure every
 * {@link POLLED_READ_RETRY_MS} while the wait's deadline allows. The last
 * transient failure is thrown once the deadline has passed and `minimumAttempts`
 * were made; any other failure is thrown at once.
 */
export async function readWithinDeadline<T>(
  read: () => Promise<T>,
  deadline: number,
  clock: PolledReadClock = SYSTEM_CLOCK,
  minimumAttempts = 1,
): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await read();
    } catch (error) {
      const remaining = deadline - clock.now();
      const attemptsOwed = attempt < minimumAttempts;
      if (
        !(error instanceof ArgoReadError) ||
        !isTransientArgoRead(error) ||
        (!attemptsOwed && remaining <= 0)
      ) {
        throw error;
      }
      await clock.sleep(announceRepeat(error, remaining, attemptsOwed));
    }
  }
}

/** The ArgoCD API origin: `ARGOCD_SERVER_URL`, else the public route. */
export function serverUrl(): string {
  const configured = Bun.env["ARGOCD_SERVER_URL"];
  return configured === undefined || configured === ""
    ? DEFAULT_SERVER_URL
    : configured;
}

/**
 * A one-off read: transient failures repeat for {@link ONE_OFF_READ_WINDOW_MS},
 * and until {@link ONE_OFF_READ_ATTEMPTS} attempts were made.
 */
export function readOnce<T>(
  read: () => Promise<T>,
  clock: PolledReadClock = SYSTEM_CLOCK,
): Promise<T> {
  return readWithinDeadline(
    read,
    clock.now() + ONE_OFF_READ_WINDOW_MS,
    clock,
    ONE_OFF_READ_ATTEMPTS,
  );
}

/**
 * GET an ArgoCD application. A transport failure or 5xx is repeated as
 * {@link readOnce} describes; any other non-200 fails at once with the
 * status and a body snippet as an {@link ArgoReadError}. A deadline-bounded
 * wait reads through {@link getApplicationWithin} instead.
 */
export function getApplication(
  appName: string,
  token: string,
  refresh?: "hard",
): Promise<Record<string, unknown>> {
  return readOnce(() => fetchApplication(appName, token, refresh));
}

async function fetchApplication(
  appName: string,
  token: string,
  refresh?: "hard",
): Promise<Record<string, unknown>> {
  const url = new URL(
    `/api/v1/applications/${encodeURIComponent(appName)}`,
    serverUrl(),
  );
  if (refresh !== undefined) {
    url.searchParams.set("refresh", refresh);
  }
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${token}` },
    redirect: "follow",
    signal: AbortSignal.timeout(30_000),
  }).catch((error: unknown) => {
    throw new ArgoReadError(
      `ERROR: ${url.toString()} got no answer: ${String(error)}`,
      undefined,
      { cause: error },
    );
  });
  if (res.status !== 200) {
    const text = await res.text();
    const body = text.slice(0, 1024);
    throw new ArgoReadError(
      `ERROR: ${url.toString()} returned HTTP ${res.status.toString()}\n` +
        `Response body (first 1KB): ${body}` +
        // ArgoCD evaluates RBAC against the application's project, which it
        // cannot look up for a name that does not exist, so a missing
        // Application is a 403 and not a 404 on this endpoint. Say so, rather
        // than leaving a typo'd or already-deleted name looking like a token
        // problem. (Passing `project` would make it a clean 404, but most
        // callers here do not know it — `delete-application` does, which is why
        // its wait loop can rely on the 404.)
        (res.status === 403
          ? `\nA 403 here can mean the Application does not exist: the name is ` +
            `unknown to ArgoCD, so it cannot resolve the project this request ` +
            `would be authorized against.`
          : ""),
      res.status,
    );
  }
  const data = ApplicationBodySchema.safeParse(await res.json());
  if (!data.success) {
    throw new Error(`${url.toString()} returned a non-object body`);
  }
  return data.data;
}

/** {@link getApplication} for a wait that repeats its read until `deadline`. */
export function getApplicationWithin(
  appName: string,
  token: string,
  deadline: number,
): Promise<Record<string, unknown>> {
  return readWithinDeadline(() => fetchApplication(appName, token), deadline);
}

/** Render an Application at `revision`, repeating a transient failure like {@link getApplication}. */
export function getApplicationManifests(
  appName: string,
  revision: string,
  token: string,
): Promise<readonly string[]> {
  return readOnce(() => fetchApplicationManifests(appName, revision, token));
}

async function fetchApplicationManifests(
  appName: string,
  revision: string,
  token: string,
): Promise<readonly string[]> {
  const manifestsUrl = new URL(
    `/api/v1/applications/${encodeURIComponent(appName)}/manifests`,
    serverUrl(),
  );
  manifestsUrl.searchParams.set("revision", revision);
  const response = await fetch(manifestsUrl, {
    headers: { Authorization: `Bearer ${token}` },
    redirect: "follow",
    signal: AbortSignal.timeout(60_000),
  }).catch((error: unknown) => {
    throw new ArgoReadError(
      `Could not render ${appName} from ${manifestsUrl.toString()}: no answer: ${String(error)}`,
      undefined,
      { cause: error },
    );
  });
  if (!response.ok) {
    const text = await response.text();
    throw new ArgoReadError(
      `Could not render ${appName} from ${manifestsUrl.toString()}: ` +
        `HTTP ${response.status.toString()}\n${text.slice(0, 1024)}`,
      response.status,
    );
  }
  const body: unknown = await response.json();
  return ManifestResponseSchema.parse(body).manifests;
}

/** List every Application visible to `token`. */
async function getApplications(token: string): Promise<unknown> {
  const url = `${serverUrl()}/api/v1/applications`;
  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${token}` },
    redirect: "follow",
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) {
    const text = await response.text();
    const body = text.slice(0, 1024);
    throw new Error(
      `ERROR: ${url} returned HTTP ${response.status.toString()}\n${body}`,
    );
  }
  return response.json();
}

const LIFECYCLE_POLL_INTERVAL_MS = 10_000;

const jsonAuthHeaders = (token: string): Record<string, string> => ({
  Authorization: `Bearer ${token}`,
  "Content-Type": "application/json",
});

async function deleteApplication(
  appName: string,
  project: string,
  timeoutSeconds: number,
  dryRun: boolean,
): Promise<void> {
  console.log(
    `--- argocd delete-application: ${project}/${appName}${dryRun ? " (dry run)" : ""}`,
  );
  if (dryRun) {
    console.log(
      `DRYRUN: would foreground-cascade delete ArgoCD app ${project}/${appName}`,
    );
    return;
  }
  const token = requireEnv("ARGOCD_TOKEN");
  const url = new URL(
    `/api/v1/applications/${encodeURIComponent(appName)}`,
    serverUrl(),
  );
  url.searchParams.set("cascade", "true");
  url.searchParams.set("propagationPolicy", "foreground");
  url.searchParams.set("project", project);
  const res = await fetch(url, {
    method: "DELETE",
    headers: jsonAuthHeaders(token),
    signal: AbortSignal.timeout(30_000),
  });
  if (res.status !== 404 && !res.ok) {
    const text = await res.text();
    throw new Error(
      `Application deletion failed: HTTP ${res.status.toString()} ${res.statusText}\n${text.slice(0, 1024)}`,
    );
  }
  if (res.status === 404) {
    console.log(`already deleted: ${appName}`);
    return;
  }
  const getUrl = new URL(
    `/api/v1/applications/${encodeURIComponent(appName)}`,
    serverUrl(),
  );
  getUrl.searchParams.set("project", project);
  const deadline = Date.now() + timeoutSeconds * 1000;
  let elapsed = 0;
  while (Date.now() < deadline) {
    const getRes = await fetch(getUrl, {
      headers: { Authorization: `Bearer ${token}` },
      redirect: "follow",
      signal: AbortSignal.timeout(30_000),
    });
    if (getRes.status === 404) {
      console.log(`deleted: ${appName}`);
      return;
    }
    if (getRes.status !== 200) {
      const text = await getRes.text();
      throw new Error(
        `ERROR: ${getUrl.href} returned HTTP ${getRes.status.toString()}\n` +
          `Response body (first 1KB): ${text.slice(0, 1024)}`,
      );
    }
    console.log(
      `${appName}: deletion pending (${elapsed.toString()}/${timeoutSeconds.toString()}s)`,
    );
    await Bun.sleep(LIFECYCLE_POLL_INTERVAL_MS);
    elapsed += LIFECYCLE_POLL_INTERVAL_MS / 1000;
  }
  throw new Error(
    `Timeout: ${appName} was not deleted within ${timeoutSeconds.toString()}s`,
  );
}

async function waitDeletion(opts: {
  appName: string;
  group: string;
  version: string;
  kind: string;
  namespace: string;
  timeoutSeconds: number;
  dryRun: boolean;
}): Promise<void> {
  const { appName, group, version, kind, namespace, timeoutSeconds, dryRun } =
    opts;
  const label = `${kind} (group=${group}, ns=${namespace})`;
  console.log(
    `--- argocd wait-deletion: ${label} in ${appName}${dryRun ? " (dry run)" : ""}`,
  );
  if (dryRun) {
    console.log(
      `DRYRUN: would wait for all ${label} to be deleted from app ${appName}`,
    );
    return;
  }
  const token = requireEnv("ARGOCD_TOKEN");
  const deadline = Date.now() + timeoutSeconds * 1000;
  let elapsed = 0;
  while (Date.now() < deadline) {
    const app = await getApplicationWithin(appName, token, deadline);
    const status = ApplicationBodySchema.safeParse(app["status"]);
    const resources =
      status.success && Array.isArray(status.data["resources"])
        ? status.data["resources"]
        : [];
    const remaining = resources.filter((entry: unknown) => {
      const resource = ApplicationBodySchema.safeParse(entry);
      return (
        resource.success &&
        resource.data["group"] === group &&
        resource.data["version"] === version &&
        resource.data["kind"] === kind &&
        resource.data["namespace"] === namespace
      );
    }).length;
    console.log(
      `${label}: ${remaining.toString()} remaining (${elapsed.toString()}/${timeoutSeconds.toString()}s)`,
    );
    if (remaining === 0) {
      console.log(`${label} is fully deleted.`);
      return;
    }
    await Bun.sleep(LIFECYCLE_POLL_INTERVAL_MS);
    elapsed += LIFECYCLE_POLL_INTERVAL_MS / 1000;
  }
  throw new Error(
    `Timeout: ${label} was not fully deleted within ${timeoutSeconds.toString()}s`,
  );
}

type TerminationRequest =
  | { readonly ok: true }
  | { readonly detail: string; readonly ok: false };

async function requestOperationTermination(
  appName: string,
  token: string,
): Promise<TerminationRequest> {
  const url = new URL(
    `/api/v1/applications/${encodeURIComponent(appName)}/operation`,
    serverUrl(),
  );
  const response = await fetch(url, {
    method: "DELETE",
    headers: jsonAuthHeaders(token),
    signal: AbortSignal.timeout(30_000),
  });
  if (response.ok) return { ok: true };
  const text = await response.text();
  return {
    detail: `HTTP ${response.status.toString()} ${response.statusText}\n${text.slice(0, 1024)}`,
    ok: false,
  };
}

export const applicationLifecycle = {
  getApplications,
  deleteApplication,
  waitDeletion,
  requestOperationTermination,
} as const;
