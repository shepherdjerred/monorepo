import { Hono, type Context } from "hono";
import { verify } from "@octokit/webhooks-methods";
import type { Client } from "@temporalio/client";
import {
  handleClosedPr,
  startCancelCiPipelines,
  type CancelStartFn,
} from "./pr-closed.ts";
import { jsonLog } from "./webhook-log.ts";
import { pullRequestTarget } from "#lib/pull-request-target.ts";
import {
  prWebhookReceivedTotal,
  prWebhookSignatureFailuresTotal,
  prWebhookSkippedTotal,
} from "#observability/metrics.ts";
import {
  CONFLICT_CHECK_ACTIONS,
  PullRequestEventSchema,
  PushEventSchema,
} from "./github-webhook-schema.ts";
import {
  captureConflictCheckStartError,
  startCheckPrMergeConflictsForMain,
  startCheckPrMergeConflictsForPr,
} from "./conflict-check-starts.ts";
import {
  captureCodeReviewWebhookError,
  CODE_REVIEW_START_ACTIONS,
  CODE_REVIEW_STOP_ACTIONS,
  startPrCodeReviewFromWebhook,
  stopPrCodeReviewFromWebhook,
  type CodeReviewPrStartArgs,
  type CodeReviewPrStopArgs,
} from "./code-review-starts.ts";

const DEFAULT_PORT = 9466;

export type WebhookHandle = {
  port: number;
  close: () => Promise<void>;
};

type MainStart = Parameters<typeof startCheckPrMergeConflictsForMain>[1];
type PrStart = Parameters<typeof startCheckPrMergeConflictsForPr>[1];
export type ConflictCheckMainStartFn = (args: MainStart) => Promise<void>;
export type ConflictCheckPrStartFn = (args: PrStart) => Promise<void>;
export type CodeReviewPrStartFn = (
  args: CodeReviewPrStartArgs,
) => Promise<void>;
export type CodeReviewPrStopFn = (args: CodeReviewPrStopArgs) => Promise<void>;
const noopCancel: CancelStartFn = () => Promise.resolve();
const noopConflictMain: ConflictCheckMainStartFn = () => Promise.resolve();
const noopConflictPr: ConflictCheckPrStartFn = () => Promise.resolve();
const noopCodeReviewStart: CodeReviewPrStartFn = () => Promise.resolve();
const noopCodeReviewStop: CodeReviewPrStopFn = () => Promise.resolve();

/**
 * Verify the `X-Hub-Signature-256` HMAC. Returns a `Response` to return on
 * failure, or `null` when the signature is valid. Extracted from the handler
 * to keep its cyclomatic complexity within bounds.
 */
export async function verifyWebhookSignature(
  secret: string,
  payload: string,
  signature: string,
  deliveryId: string,
): Promise<Response | null> {
  if (signature.length === 0) {
    prWebhookSignatureFailuresTotal.inc();
    jsonLog("warning", "Missing X-Hub-Signature-256", { deliveryId });
    return new Response("missing signature\n", { status: 401 });
  }

  let signatureOk: boolean;
  try {
    signatureOk = await verify(secret, payload, signature);
  } catch (error: unknown) {
    prWebhookSignatureFailuresTotal.inc();
    jsonLog("warning", "Signature verify threw", {
      deliveryId,
      error: error instanceof Error ? error.message : String(error),
    });
    return new Response("bad signature\n", { status: 401 });
  }

  if (!signatureOk) {
    prWebhookSignatureFailuresTotal.inc();
    jsonLog("warning", "Bad X-Hub-Signature-256", { deliveryId });
    return new Response("bad signature\n", { status: 401 });
  }

  return null;
}

type PushHandlerArgs = {
  c: Context;
  secret: string;
  payload: string;
  signature: string;
  deliveryId: string;
  startConflictCheckMain: ConflictCheckMainStartFn;
};

async function handlePushEvent(args: PushHandlerArgs): Promise<Response> {
  const { c, secret, payload, signature, deliveryId, startConflictCheckMain } =
    args;
  const sigFailure = await verifyWebhookSignature(
    secret,
    payload,
    signature,
    deliveryId,
  );
  if (sigFailure !== null) {
    return sigFailure;
  }

  let parsed;
  try {
    parsed = PushEventSchema.parse(JSON.parse(payload));
  } catch (error: unknown) {
    // Use a push-namespaced reason so dashboards can tell push vs pull_request
    // parse failures apart — same convention as `push:non-main-ref` below.
    prWebhookSkippedTotal.inc({ reason: "push:schema-parse-failed" });
    jsonLog("warning", "Failed to parse push payload", {
      deliveryId,
      error: error instanceof Error ? error.message : String(error),
    });
    return c.text("bad payload\n", 400);
  }

  prWebhookReceivedTotal.inc({ event: "push", action: "push" });

  if (parsed.ref !== "refs/heads/main") {
    prWebhookSkippedTotal.inc({ reason: "push:non-main-ref" });
    jsonLog("info", "Ignoring push to non-main ref", {
      deliveryId,
      ref: parsed.ref,
    });
    return c.text("ignored: non-main ref\n");
  }

  try {
    await startConflictCheckMain({
      owner: parsed.repository.owner.login,
      repo: parsed.repository.name,
      mainSha: parsed.after,
    });
  } catch (error: unknown) {
    captureConflictCheckStartError(error, {
      deliveryId,
      trigger: "push-to-main",
      owner: parsed.repository.owner.login,
      repo: parsed.repository.name,
      mainSha: parsed.after,
    });
    return c.text("conflict-check start failed\n", 500);
  }

  jsonLog("info", "Started merge-conflict check from push to main", {
    deliveryId,
    mainSha: parsed.after,
  });
  return c.text("started\n");
}

/**
 * Also recheck a child registered after draft creation when it becomes ready.
 * A failed start is reported without failing the webhook delivery.
 */
async function maybeStartConflictCheckPr(
  startConflictCheckPr: ConflictCheckPrStartFn,
  args: PrStart & {
    registeredChild: boolean;
    action: string;
    deliveryId: string;
  },
): Promise<void> {
  if (
    !CONFLICT_CHECK_ACTIONS.has(args.action) &&
    !(args.registeredChild && args.action === "ready_for_review")
  ) {
    return;
  }
  try {
    await startConflictCheckPr({
      owner: args.owner,
      repo: args.repo,
      prNumber: args.prNumber,
      headSha: args.headSha,
      baseRef: args.baseRef,
    });
  } catch (error: unknown) {
    captureConflictCheckStartError(error, {
      deliveryId: args.deliveryId,
      trigger: "pull_request",
      action: args.action,
      owner: args.owner,
      repo: args.repo,
      prNumber: args.prNumber,
    });
  }
}

async function maybeReconcileCodeReviewPr(
  hooks: {
    startCodeReviewPr: CodeReviewPrStartFn;
    stopCodeReviewPr: CodeReviewPrStopFn;
  },
  args: {
    owner: string;
    repo: string;
    prNumber: number;
    headSha: string;
    baseRef: string;
    draft: boolean;
    action: string;
    deliveryId: string;
  },
): Promise<void> {
  if (CODE_REVIEW_STOP_ACTIONS.has(args.action)) {
    try {
      await hooks.stopCodeReviewPr({
        owner: args.owner,
        repo: args.repo,
        prNumber: args.prNumber,
        headSha: args.headSha,
        reason: `pull_request.${args.action}`,
      });
    } catch (error: unknown) {
      captureCodeReviewWebhookError(error, {
        deliveryId: args.deliveryId,
        action: args.action,
        owner: args.owner,
        repo: args.repo,
        prNumber: args.prNumber,
      });
    }
    return;
  }

  if (
    !CODE_REVIEW_START_ACTIONS.has(args.action) ||
    args.draft ||
    args.baseRef !== "main"
  ) {
    return;
  }

  try {
    await hooks.startCodeReviewPr({
      owner: args.owner,
      repo: args.repo,
      prNumber: args.prNumber,
      headSha: args.headSha,
      baseRef: args.baseRef,
    });
  } catch (error: unknown) {
    captureCodeReviewWebhookError(error, {
      deliveryId: args.deliveryId,
      action: args.action,
      owner: args.owner,
      repo: args.repo,
      prNumber: args.prNumber,
      headSha: args.headSha,
    });
  }
}

/**
 * Optional hooks supplied to `buildWebhookApp` — bundled so the test-time
 * call sites stay legible and the function signature stays under the params
 * cap. Production wires every hook; tests opt in to the ones they need.
 */
export type WebhookHooks = {
  startCancel?: CancelStartFn;
  startConflictCheckMain?: ConflictCheckMainStartFn;
  startConflictCheckPr?: ConflictCheckPrStartFn;
  startCodeReviewPr?: CodeReviewPrStartFn;
  stopCodeReviewPr?: CodeReviewPrStopFn;
};

/**
 * Pure handler — kept separate from Bun.serve so tests can drive it
 * directly without binding a real port.
 *
 * Scope: the GitHub webhook server is the ingress for the merge-conflict
 * check (`push` to main + per-PR `pull_request` actions), weighted round-robin
 * PR code-review orchestration (`prCodeReviewWorkflow` on ready PRs targeting
 * `main`, stopped on close or conversion to draft), and cancelling
 * still-running CI pipelines when a PR is `closed`.
 */
export function buildWebhookApp(
  secret: string,
  hooks: WebhookHooks = {},
): Hono {
  const startCancel = hooks.startCancel ?? noopCancel;
  const startConflictCheckMain =
    hooks.startConflictCheckMain ?? noopConflictMain;
  const startConflictCheckPr = hooks.startConflictCheckPr ?? noopConflictPr;
  const startCodeReviewPr = hooks.startCodeReviewPr ?? noopCodeReviewStart;
  const stopCodeReviewPr = hooks.stopCodeReviewPr ?? noopCodeReviewStop;
  const app = new Hono();

  app.get("/healthz", (c) => c.text("ok\n"));

  app.post("/webhook", async (c) => {
    const event = c.req.header("x-github-event") ?? "";
    const signature = c.req.header("x-hub-signature-256") ?? "";
    const deliveryId = c.req.header("x-github-delivery") ?? "";
    const payload = await c.req.text();

    if (event === "ping") {
      jsonLog("info", "Received ping", { deliveryId });
      return c.text("pong\n");
    }

    if (event === "push") {
      return handlePushEvent({
        c,
        secret,
        payload,
        signature,
        deliveryId,
        startConflictCheckMain,
      });
    }

    if (event !== "pull_request") {
      prWebhookSkippedTotal.inc({ reason: "non-pull-request-event" });
      jsonLog("info", "Ignoring non-pull_request event", { event, deliveryId });
      return c.text("ignored\n");
    }

    const sigFailure = await verifyWebhookSignature(
      secret,
      payload,
      signature,
      deliveryId,
    );
    if (sigFailure !== null) {
      return sigFailure;
    }

    let parsed;
    try {
      parsed = PullRequestEventSchema.parse(JSON.parse(payload));
    } catch (error: unknown) {
      prWebhookSkippedTotal.inc({ reason: "schema-parse-failed" });
      jsonLog("warning", "Failed to parse pull_request payload", {
        deliveryId,
        error: error instanceof Error ? error.message : String(error),
      });
      return c.text("bad payload\n", 400);
    }

    const action = parsed.action;
    const baseRef = pullRequestTarget(parsed.pull_request);
    prWebhookReceivedTotal.inc({ event: "pull_request", action });

    await maybeReconcileCodeReviewPr(
      { startCodeReviewPr, stopCodeReviewPr },
      {
        owner: parsed.repository.owner.login,
        repo: parsed.repository.name,
        prNumber: parsed.pull_request.number,
        headSha: parsed.pull_request.head.sha,
        baseRef,
        draft: parsed.pull_request.draft ?? false,
        action,
        deliveryId,
      },
    );

    // PR closed (merged or plain close): stop any still-active CI pipelines
    // for the head branch. Delegated to handleClosedPr — it does not skip draft
    // or bot PRs (Renovate branches churn the most CI).
    if (action === "closed") {
      return handleClosedPr(parsed, deliveryId, startCancel);
    }

    await maybeStartConflictCheckPr(startConflictCheckPr, {
      owner: parsed.repository.owner.login,
      repo: parsed.repository.name,
      prNumber: parsed.pull_request.number,
      headSha: parsed.pull_request.head.sha,
      baseRef,
      registeredChild:
        baseRef === "main" && parsed.pull_request.base.ref !== "main",
      action,
      deliveryId,
    });

    return c.text("ok\n");
  });

  return app;
}

export function startGithubWebhook(client: Client): WebhookHandle {
  const secret = Bun.env["GITHUB_WEBHOOK_SECRET"];
  if (secret === undefined || secret === "") {
    throw new Error("GITHUB_WEBHOOK_SECRET environment variable is required");
  }

  const port = Number.parseInt(
    Bun.env["GITHUB_WEBHOOK_PORT"] ?? String(DEFAULT_PORT),
    10,
  );

  const app = buildWebhookApp(secret, {
    startCancel: (input) => startCancelCiPipelines(client, input),
    startConflictCheckMain: (args) =>
      startCheckPrMergeConflictsForMain(client, args),
    startConflictCheckPr: (args) =>
      startCheckPrMergeConflictsForPr(client, args),
    startCodeReviewPr: (args) => startPrCodeReviewFromWebhook(client, args),
    stopCodeReviewPr: (args) => stopPrCodeReviewFromWebhook(client, args),
  });

  const server = Bun.serve({
    port,
    hostname: "0.0.0.0",
    fetch: app.fetch,
  });

  jsonLog("info", "GitHub webhook server started", { port });

  return {
    port,
    async close() {
      await server.stop();
      jsonLog("info", "GitHub webhook server stopped");
    },
  };
}
