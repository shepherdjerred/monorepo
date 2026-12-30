import { cancellationSignal } from "@temporalio/activity";
import { z } from "zod";
import { SCOUT_SUPPORT_REPOSITORY_NAME } from "@shepherdjerred/ops-model/support/github.ts";
import {
  createGitHubAppInstallationToken,
  type FetchLike,
} from "#lib/github-app-token.ts";
import { postApprovedGitHubComment } from "./github-comment.ts";
import { createGitHubSupportQueue } from "./github-queue.ts";

const CredentialsSchema = z.object({
  SUPPORT_GITHUB_DELIVERY_TOKEN: z.string().min(32),
  SUPPORT_GITHUB_APP_ID: z.string().regex(/^\d+$/u),
  SUPPORT_GITHUB_APP_INSTALLATION_ID: z.string().regex(/^\d+$/u),
  SUPPORT_GITHUB_APP_PRIVATE_KEY: z.string().min(1),
});

export async function processSupportGitHubDelivery(input: {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly signal: AbortSignal;
  readonly fetch: FetchLike;
  readonly mint: typeof createGitHubAppInstallationToken;
}): Promise<"idle" | "delivered" | "failed" | "unknown"> {
  const credentials = CredentialsSchema.safeParse(input.env).data;
  if (credentials === undefined)
    throw new Error(
      "Support GitHub delivery credentials are missing or invalid",
    );
  const queue = createGitHubSupportQueue({
    token: credentials.SUPPORT_GITHUB_DELIVERY_TOKEN,
    signal: input.signal,
    fetch: input.fetch,
  });
  // Every execution gets a fresh claim. Losing an Activity must never replay
  // its former sending claim, even if someone resets the enclosing Workflow.
  const work = await queue.claim(crypto.randomUUID());
  if (work === null) return "idle";
  const signal = AbortSignal.any([input.signal, AbortSignal.timeout(20_000)]);
  const outcome = await postApprovedGitHubComment({
    work,
    signal,
    fetch: input.fetch,
    token: async () => {
      const installation = await input.mint({
        env: {
          GITHUB_APP_ID: credentials.SUPPORT_GITHUB_APP_ID,
          GITHUB_APP_INSTALLATION_ID:
            credentials.SUPPORT_GITHUB_APP_INSTALLATION_ID,
          GITHUB_APP_PRIVATE_KEY: credentials.SUPPORT_GITHUB_APP_PRIVATE_KEY,
        },
        repositories: [SCOUT_SUPPORT_REPOSITORY_NAME],
        permissions: { issues: "write" },
        fetch: (url, init) =>
          input.fetch(url, { ...init, signal, redirect: "error" }),
      });
      return installation.token;
    },
  });
  try {
    await queue.settle(work, outcome);
  } catch {
    // A settlement retry carries exactly the same attempt and receipt.
    await queue.settle(work, outcome);
  }
  return outcome.state;
}

export function deliverSupportGitHubReply() {
  return processSupportGitHubDelivery({
    env: Bun.env,
    signal: cancellationSignal(),
    fetch,
    mint: createGitHubAppInstallationToken,
  });
}
