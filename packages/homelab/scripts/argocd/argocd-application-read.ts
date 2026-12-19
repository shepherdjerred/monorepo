/**
 * ArgoCD Application reads. Reads made by a deadline-bounded wait (an operation, its clearing, health or
 * deletion). Such a wait already repeats its read until the deadline, so a read
 * that reached no ArgoCD answer is a missed observation, not a verdict: the
 * Cloudflare tunnel in front of `argocd.sjer.red` answers 502/530 for a few
 * seconds whenever cloudflared reconfigures, which includes the sync of
 * `argocd-tunnel` itself. A one-off read outside a wait still fails fast.
 *
 * Only reads are repeated. A 4xx describes the request (token, RBAC, a missing
 * Application) and is never repeated, and every decision is still made from the
 * one answer the read finally returns.
 */

import { z } from "zod";

const DEFAULT_SERVER_URL = "https://argocd.sjer.red";

const ApplicationBodySchema = z.record(z.string(), z.unknown());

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

/**
 * Run `read` until it answers, repeating a transient failure every
 * {@link POLLED_READ_RETRY_MS} while the wait's deadline allows. The last
 * transient failure is thrown once the deadline passes; any other failure is
 * thrown at once.
 */
export async function readWithinDeadline<T>(
  read: () => Promise<T>,
  deadline: number,
  clock: PolledReadClock = SYSTEM_CLOCK,
): Promise<T> {
  for (;;) {
    try {
      return await read();
    } catch (error) {
      const remaining = deadline - clock.now();
      if (
        !(error instanceof ArgoReadError) ||
        !isTransientArgoRead(error) ||
        remaining <= 0
      ) {
        throw error;
      }
      console.log(
        `ArgoCD read unavailable (${error.status === undefined ? "no answer" : `HTTP ${error.status.toString()}`}); ` +
          `repeating within the wait (${Math.ceil(remaining / 1000).toString()}s left)`,
      );
      await clock.sleep(Math.min(POLLED_READ_RETRY_MS, remaining));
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
 * GET an ArgoCD application. One read fails fast on any non-200, surfacing the
 * status and a body snippet as an {@link ArgoReadError}; a deadline-bounded
 * wait reads through {@link getApplicationWithin}, which repeats a transport
 * failure or 5xx until its deadline (see {@link readWithinDeadline}).
 */
export async function getApplication(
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
  return readWithinDeadline(() => getApplication(appName, token), deadline);
}
