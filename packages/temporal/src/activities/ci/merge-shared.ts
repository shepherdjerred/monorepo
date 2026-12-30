import { setTimeout as delay } from "node:timers/promises";
import { ApplicationFailure } from "@temporalio/common";
import {
  MERGE_RELEASE,
  type MergeRelease,
} from "@shepherdjerred/ops-model/merge-release.ts";
import {
  MergeTrainDispatchSchema,
  MergeTrainOutcomeSchema,
  type MergeTrainDispatch,
  type MergeTrainOutcome,
  type MergeTrainWork,
} from "@shepherdjerred/ops-model/merge-train.ts";
import { z } from "zod";

export const MergeWorkerCredentialsSchema = z.object({
  MERGE_WORKER_TOKEN: z.string().trim().min(1),
  MERGE_WOODPECKER_TOKEN: z.string().trim().min(1),
  MERGE_GITHUB_APP_ID: z.string().trim().regex(/^\d+$/u),
  MERGE_GITHUB_APP_INSTALLATION_ID: z.string().trim().regex(/^\d+$/u),
  MERGE_GITHUB_APP_PRIVATE_KEY: z.string().trim().min(1),
});
export type MergeWorkerCredentials = z.infer<
  typeof MergeWorkerCredentialsSchema
>;
export type ActiveMergeRelease = Extract<MergeRelease, { stage: "active" }>;

export function resolveActiveMergeWorker(deps: {
  env: Readonly<Record<string, string | undefined>>;
  release?: MergeRelease;
}): { release: ActiveMergeRelease; env: MergeWorkerCredentials } | null {
  const release = deps.release ?? MERGE_RELEASE;
  if (release.stage !== "active") return null;
  const configured = MergeWorkerCredentialsSchema.safeParse(deps.env);
  if (!configured.success) {
    throw ApplicationFailure.nonRetryable(
      "Incomplete Merge worker credentials",
      "MergeConfigurationError",
    );
  }
  return { release, env: configured.data };
}

export function mergeAppTokenRequest(
  env: Pick<
    MergeWorkerCredentials,
    | "MERGE_GITHUB_APP_ID"
    | "MERGE_GITHUB_APP_INSTALLATION_ID"
    | "MERGE_GITHUB_APP_PRIVATE_KEY"
  >,
  request: (url: string, init: RequestInit) => Promise<Response>,
  signal: AbortSignal,
) {
  return {
    env: {
      GITHUB_APP_ID: env.MERGE_GITHUB_APP_ID,
      GITHUB_APP_INSTALLATION_ID: env.MERGE_GITHUB_APP_INSTALLATION_ID,
      GITHUB_APP_PRIVATE_KEY: env.MERGE_GITHUB_APP_PRIVATE_KEY,
    },
    fetch: (url: string, init: RequestInit) =>
      request(url, { ...init, signal }),
    repositories: ["monorepo"],
  };
}

export type MergeHubCallOptions = {
  env: Readonly<Record<string, string | undefined>>;
  signal: AbortSignal;
  request?: (url: string, init: RequestInit) => Promise<Response>;
  sleep?: (ms: number) => Promise<void>;
  path: string;
  label: string;
  body: unknown;
  token: string;
  headers?: Record<string, string>;
  allowNotFoundWork?: boolean;
  /** Retry transient connection / 502-504 errors strictly on idempotent calls (e.g. Hub claim). */
  retryTransient?: boolean;
};

export async function spawnToolkitMerge(
  work: unknown,
  env: {
    MERGE_GH_TOKEN: string;
    MERGE_WOODPECKER_TOKEN?: string;
  },
  signal: AbortSignal,
): Promise<unknown> {
  // Use the image's compiled CLI, never a workspace binary. Do not inherit
  // the parent worker's GitHub App private key, Hub bearer or other grants.
  signal.throwIfAborted();
  const child = Bun.spawn(
    ["/usr/local/bin/toolkit", "merge", "execute", "--json"],
    {
      env,
      stdin: new Blob([JSON.stringify(work)]),
      stdout: "pipe",
      stderr: "ignore",
      windowsHide: true,
      signal,
    },
  );
  const [code, output] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
  ]);
  if (code !== 0)
    throw new Error("Merge execute adapter exited unsuccessfully");
  return JSON.parse(output);
}

async function* textLines(stream: ReadableStream<Uint8Array>) {
  const decoder = new TextDecoder();
  let buffered = "";
  for await (const chunk of stream) {
    const parts = (buffered + decoder.decode(chunk, { stream: true })).split(
      "\n",
    );
    buffered = parts.pop() ?? "";
    yield* parts;
  }
  if (buffered !== "") yield buffered;
}

/** Run train work in the same isolated CLI. The child reports each landing
 * step as a line and waits for the answer, so it can keep a durable record in
 * Hub without ever holding the Hub credential. */
export async function spawnToolkitTrain(
  work: MergeTrainWork,
  env: { MERGE_GH_TOKEN: string; MERGE_WOODPECKER_TOKEN?: string },
  signal: AbortSignal,
  options: {
    record: (step: MergeTrainDispatch) => Promise<boolean>;
    command?: string[];
  },
): Promise<MergeTrainOutcome> {
  signal.throwIfAborted();
  const child = Bun.spawn(
    options.command ?? [
      "/usr/local/bin/toolkit",
      "merge",
      "execute-train",
      "--json",
    ],
    {
      env,
      stdin: "pipe",
      stdout: "pipe",
      stderr: "ignore",
      windowsHide: true,
      signal,
    },
  );
  const send = async (value: unknown) => {
    await child.stdin.write(JSON.stringify(value) + "\n");
    await child.stdin.flush();
  };
  let outcome: MergeTrainOutcome | undefined;
  try {
    await send(work);
    for await (const line of textLines(child.stdout)) {
      const message = z
        .union([MergeTrainDispatchSchema, MergeTrainOutcomeSchema])
        .parse(JSON.parse(line));
      if (message.kind === "dispatch") {
        await send({ recorded: await options.record(message) });
      } else {
        outcome = message;
        await child.stdin.end();
      }
    }
    if (outcome === undefined || (await child.exited) !== 0) {
      throw new Error("Merge execute-train adapter exited unsuccessfully");
    }
    return outcome;
  } finally {
    // After any failure here the child must not go on to send a request.
    child.kill();
  }
}

const TRANSIENT_HUB_CLAIM_STATUSES: ReadonlySet<number> = new Set([
  502, 503, 504,
]);
const TRANSIENT_HUB_CLAIM_CODES: ReadonlySet<string> = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "ConnectionRefused",
  "ECONNABORTED",
  "EPIPE",
  "UND_ERR_SOCKET",
]);
const TRANSIENT_HUB_CLAIM_MESSAGE_RE =
  /\b(?:ECONNREFUSED|ECONNRESET|ConnectionRefused)\b/u;
const HUB_CLAIM_RETRY_DELAYS_MS = [500, 1500, 3000] as const;

function readErrorProperty(value: unknown, key: "code" | "cause"): unknown {
  if (typeof value !== "object" || value === null || !(key in value)) {
    return undefined;
  }
  return Object.getOwnPropertyDescriptor(value, key)?.value;
}

function isTransientHubClaimError(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; current !== undefined && depth < 6; depth++) {
    const code = readErrorProperty(current, "code");
    if (typeof code === "string" && TRANSIENT_HUB_CLAIM_CODES.has(code)) {
      return true;
    }
    if (
      current instanceof Error &&
      TRANSIENT_HUB_CLAIM_MESSAGE_RE.test(current.message)
    ) {
      return true;
    }
    current = readErrorProperty(current, "cause");
  }
  return false;
}

async function pauseHubClaim(
  ms: number,
  signal: AbortSignal,
  sleep?: (milliseconds: number) => Promise<void>,
): Promise<void> {
  if (sleep !== undefined) {
    await sleep(ms);
    signal.throwIfAborted();
    return;
  }
  await delay(ms, undefined, { signal });
}

async function sendMergeHubRequest(options: {
  url: string;
  method: "GET" | "POST";
  headers: Record<string, string>;
  body: string | undefined;
  signal: AbortSignal;
  send: (url: string, init: RequestInit) => Promise<Response>;
  sleep?: (ms: number) => Promise<void>;
  retryTransient: boolean;
}): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    options.signal.throwIfAborted();
    const waitMs = options.retryTransient
      ? HUB_CLAIM_RETRY_DELAYS_MS[attempt]
      : undefined;
    let response: Response;
    try {
      response = await options.send(options.url, {
        method: options.method,
        redirect: "error",
        headers: options.headers,
        ...(options.body === undefined ? {} : { body: options.body }),
        signal: AbortSignal.any([options.signal, AbortSignal.timeout(25_000)]),
      });
    } catch (error) {
      if (
        waitMs === undefined ||
        options.signal.aborted ||
        !isTransientHubClaimError(error)
      ) {
        throw error;
      }
      await pauseHubClaim(waitMs, options.signal, options.sleep);
      continue;
    }
    if (
      waitMs === undefined ||
      !TRANSIENT_HUB_CLAIM_STATUSES.has(response.status)
    ) {
      return response;
    }
    await response.body?.cancel();
    await pauseHubClaim(waitMs, options.signal, options.sleep);
  }
}

async function callMergeHub(options: {
  env: Readonly<Record<string, string | undefined>>;
  signal: AbortSignal;
  request?: (url: string, init: RequestInit) => Promise<Response>;
  sleep?: (ms: number) => Promise<void>;
  method: "GET" | "POST";
  path: string;
  label: string;
  token: string;
  headers?: Record<string, string>;
  body?: unknown;
  notFoundValue?: unknown;
  retryTransient?: boolean;
}): Promise<unknown> {
  const host = options.env["OPS_HUB_URL"]?.trim();
  const base =
    host === undefined || host === ""
      ? "http://alert-dashboard-alert-dashboard-service.alert-dashboard:7341"
      : host;
  const url = new URL(options.path, base);
  const headers: Record<string, string> = {
    Authorization: "Bearer " + options.token,
    ...options.headers,
  };
  if (options.body !== undefined) {
    headers["Content-Type"] = "application/json";
  }
  const response = await sendMergeHubRequest({
    url: url.href,
    method: options.method,
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
    signal: options.signal,
    send: options.request ?? fetch,
    ...(options.sleep === undefined ? {} : { sleep: options.sleep }),
    retryTransient: options.retryTransient === true,
  });
  if (options.notFoundValue !== undefined && response.status === 404) {
    return options.notFoundValue;
  }
  if (!response.ok) {
    const message =
      options.label + " failed with HTTP " + String(response.status);
    if (
      response.status >= 400 &&
      response.status < 500 &&
      response.status !== 429
    ) {
      throw ApplicationFailure.nonRetryable(message, "MergeRequestRejected");
    }
    throw new Error(message);
  }
  return response.json();
}

export async function getMergeHub(
  options: Omit<MergeHubCallOptions, "body" | "allowNotFoundWork"> & {
    allowNotFound?: boolean;
  },
): Promise<unknown> {
  return callMergeHub({
    ...options,
    method: "GET",
    ...(options.allowNotFound === true ? { notFoundValue: null } : {}),
  });
}

export type MergeHubDeps = Pick<
  MergeHubCallOptions,
  "env" | "signal" | "request" | "sleep"
>;

export function postMergeHubFromDeps(
  deps: MergeHubDeps,
  options: Omit<MergeHubCallOptions, keyof MergeHubDeps>,
): Promise<unknown> {
  return postMergeHub({
    env: deps.env,
    signal: deps.signal,
    ...(deps.request === undefined ? {} : { request: deps.request }),
    ...(deps.sleep === undefined ? {} : { sleep: deps.sleep }),
    ...options,
  });
}

export async function postMergeHub(
  options: MergeHubCallOptions,
): Promise<unknown> {
  return callMergeHub({
    ...options,
    method: "POST",
    ...(options.allowNotFoundWork === true
      ? { notFoundValue: { work: null } }
      : {}),
  });
}
