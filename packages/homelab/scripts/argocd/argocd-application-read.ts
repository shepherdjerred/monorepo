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
