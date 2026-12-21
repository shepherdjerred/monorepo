import { ApplicationFailure } from "@temporalio/common";
import type { MergeRelease } from "@shepherdjerred/ops-model/merge-release.ts";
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
  subcommand: "execute" | "execute-train",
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
    ["/usr/local/bin/toolkit", "merge", subcommand, "--json"],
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
    throw new Error(`Merge ${subcommand} adapter exited unsuccessfully`);
  return JSON.parse(output);
}

export async function postMergeHub(
  options: MergeHubCallOptions,
): Promise<unknown> {
  const host = options.env["OPS_HUB_URL"]?.trim();
  const base =
    host === undefined || host === ""
      ? "http://alert-dashboard-alert-dashboard-service.alert-dashboard:7341"
      : host;
  const url = new URL(options.path, base);
  const response = await (options.request ?? fetch)(url.href, {
    method: "POST",
    redirect: "error",
    headers: {
      Authorization: "Bearer " + options.token,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(options.body),
    signal: AbortSignal.any([options.signal, AbortSignal.timeout(25_000)]),
  });
  if (options.allowNotFoundWork === true && response.status === 404) {
    return { work: null };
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
