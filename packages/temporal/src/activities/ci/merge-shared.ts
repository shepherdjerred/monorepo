import { ApplicationFailure } from "@temporalio/common";
import type { MergeRelease } from "@shepherdjerred/ops-model/merge-release.ts";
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
  path: string;
  label: string;
  body: unknown;
  token: string;
  allowNotFoundWork?: boolean;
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

async function callMergeHub(options: {
  env: Readonly<Record<string, string | undefined>>;
  signal: AbortSignal;
  request?: (url: string, init: RequestInit) => Promise<Response>;
  method: "GET" | "POST";
  path: string;
  label: string;
  token: string;
  body?: unknown;
  notFoundValue?: unknown;
}): Promise<unknown> {
  const host = options.env["OPS_HUB_URL"]?.trim();
  const base =
    host === undefined || host === ""
      ? "http://alert-dashboard-alert-dashboard-service.alert-dashboard:7341"
      : host;
  const url = new URL(options.path, base);
  const headers: Record<string, string> = {
    Authorization: "Bearer " + options.token,
  };
  if (options.body !== undefined) {
    headers["Content-Type"] = "application/json";
  }
  const response = await (options.request ?? fetch)(url.href, {
    method: options.method,
    redirect: "error",
    headers,
    ...(options.body === undefined
      ? {}
      : { body: JSON.stringify(options.body) }),
    signal: AbortSignal.any([options.signal, AbortSignal.timeout(25_000)]),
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
