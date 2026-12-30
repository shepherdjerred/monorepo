import { describe, expect, it, vi } from "vitest";
import { sign } from "@octokit/webhooks-methods";
import {
  WorkflowIdConflictPolicy,
  WorkflowIdReusePolicy,
  WorkflowNotFoundError,
} from "@temporalio/common";
import { buildWebhookApp } from "./github-webhook.ts";
import type { SupportEventSink } from "./github/support-forward.ts";
import {
  startPrCodeReviewFromWebhook,
  stopPrCodeReviewFromWebhook,
  type CodeReviewPrStartArgs,
  type CodeReviewPrStopArgs,
  type WebhookCodeReviewTemporalClient,
} from "./code-review-starts.ts";
import type { CancelCiPipelinesInput } from "#shared/schemas.ts";

const SECRET = "test-webhook-secret-do-not-use-anywhere";

const RESOLVED: Promise<void> = Promise.resolve();
const noopCancel = (_input: CancelCiPipelinesInput): Promise<void> => RESOLVED;
type ConflictMainArgs = { owner: string; repo: string; mainSha: string };
type ConflictPrArgs = {
  owner: string;
  repo: string;
  prNumber: number;
  headSha: string;
  baseRef: string;
};
const noopConflictMain = (_args: ConflictMainArgs): Promise<void> => RESOLVED;
const noopConflictPr = (_args: ConflictPrArgs): Promise<void> => RESOLVED;

type CancelCall = [CancelCiPipelinesInput];
type ConflictMainCall = [ConflictMainArgs];
type ConflictPrCall = [ConflictPrArgs];

function makeBaseEvent(
  overrides: Partial<{
    action: string;
    draft: boolean;
    merged: boolean;
    userType: string;
    number: number;
    headSha: string;
    authorLogin: string;
  }> = {},
) {
  const action = overrides.action ?? "opened";
  return {
    action,
    pull_request: {
      number: overrides.number ?? 42,
      draft: overrides.draft ?? false,
      merged: overrides.merged ?? false,
      title: "Add foo support",
      base: { ref: "main", sha: "00".repeat(20) },
      head: { ref: "feature/foo", sha: overrides.headSha ?? "ab".repeat(20) },
      user: {
        login: overrides.authorLogin ?? "shepherdjerred",
        type: overrides.userType ?? "User",
      },
    },
    repository: {
      name: "monorepo",
      owner: { login: "shepherdjerred" },
    },
  };
}

async function postWebhook(
  app: ReturnType<typeof buildWebhookApp>,
  payload: unknown,
  opts: { event?: string; sign?: boolean; signature?: string } = {},
): Promise<Response> {
  const body = JSON.stringify(payload);
  const headers: Record<string, string> = {
    "content-type": "application/json",
    "x-github-event": opts.event ?? "pull_request",
    "x-github-delivery": "test-delivery-id",
  };
  if (opts.signature !== undefined) {
    headers["x-hub-signature-256"] = opts.signature;
  } else if (opts.sign !== false) {
    headers["x-hub-signature-256"] = await sign(SECRET, body);
  }
  return app.fetch(
    new Request("http://test/webhook", { method: "POST", headers, body }),
  );
}

async function closedPrScenario(merged: boolean) {
  const cancelCalls: CancelCall[] = [];
  const cancel = vi.fn(async (input: CancelCiPipelinesInput) => {
    cancelCalls.push([input]);
  });
  const app = buildWebhookApp(SECRET, { startCancel: cancel });
  const response = await postWebhook(
    app,
    makeBaseEvent({ action: "closed", merged }),
  );
  return { cancel, cancelCalls, response };
}

it("forwards only authenticated support event payloads", async () => {
  const forward = vi.fn<SupportEventSink>().mockResolvedValue(undefined);
  const app = buildWebhookApp(SECRET, { forwardSupportEvent: forward });
  const payload = { action: "created", issue: { number: 42 } };
  const invalid = await postWebhook(app, payload, {
    event: "issue_comment",
    sign: false,
  });
  expect(invalid.status).toBe(401);
  expect(forward).not.toHaveBeenCalled();
  const valid = await postWebhook(app, payload, { event: "issue_comment" });
  expect(valid.status).toBe(200);
  expect(forward).toHaveBeenCalledExactlyOnceWith("issue_comment", payload);
});

it("returns an error when Support could not durably accept an event", async () => {
  const app = buildWebhookApp(SECRET, {
    forwardSupportEvent: async () => {
      throw new Error("offline");
    },
  });
  const response = await postWebhook(
    app,
    { action: "opened" },
    { event: "issues" },
  );
  expect(response.status).toBe(503);
});

describe("buildWebhookApp signature verification", () => {
  it("returns 401 when X-Hub-Signature-256 is missing", async () => {
    const startPr = vi.fn(noopConflictPr);
    const app = buildWebhookApp(SECRET, { startConflictCheckPr: startPr });
    const res = await postWebhook(app, makeBaseEvent(), { sign: false });
    expect(res.status).toBe(401);
    expect(startPr).not.toHaveBeenCalled();
  });

  it("returns 401 when the signature is wrong", async () => {
    const startPr = vi.fn(noopConflictPr);
    const app = buildWebhookApp(SECRET, { startConflictCheckPr: startPr });
    const res = await postWebhook(app, makeBaseEvent(), {
      signature: "sha256=deadbeef",
    });
    expect(res.status).toBe(401);
    expect(startPr).not.toHaveBeenCalled();
  });

  it("ignores non-pull_request events (ping)", async () => {
    const app = buildWebhookApp(SECRET);
    const res = await postWebhook(app, { zen: "thing" }, { event: "ping" });
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("pong");
  });
});

function makePushEvent(
  overrides: Partial<{ ref: string; after: string }> = {},
): unknown {
  return {
    ref: overrides.ref ?? "refs/heads/main",
    after: overrides.after ?? "ab".repeat(20),
    repository: {
      name: "monorepo",
      owner: { login: "shepherdjerred" },
    },
  };
}

describe("buildWebhookApp push to main", () => {
  it("starts the conflict-check workflow for a push to refs/heads/main", async () => {
    const calls: ConflictMainCall[] = [];
    const startMain = vi.fn(async (args: ConflictMainArgs) => {
      calls.push([args]);
    });
    const app = buildWebhookApp(SECRET, {
      startConflictCheckMain: startMain,
    });
    const res = await postWebhook(app, makePushEvent(), { event: "push" });
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("started");
    expect(startMain).toHaveBeenCalledTimes(1);
    const call = calls[0];
    if (call === undefined) {
      throw new Error("expected one call");
    }
    expect(call[0].owner).toBe("shepherdjerred");
    expect(call[0].repo).toBe("monorepo");
    expect(call[0].mainSha).toBe("ab".repeat(20));
  });

  it("ignores pushes to refs that are not main", async () => {
    const startMain = vi.fn(noopConflictMain);
    const app = buildWebhookApp(SECRET, {
      startConflictCheckMain: startMain,
    });
    const res = await postWebhook(
      app,
      makePushEvent({ ref: "refs/heads/feature/x" }),
      { event: "push" },
    );
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("non-main");
    expect(startMain).not.toHaveBeenCalled();
  });

  it("returns 401 when a push has a bad signature", async () => {
    const startMain = vi.fn(noopConflictMain);
    const app = buildWebhookApp(SECRET, {
      startConflictCheckMain: startMain,
    });
    const res = await postWebhook(app, makePushEvent(), {
      event: "push",
      signature: "sha256=deadbeef",
    });
    expect(res.status).toBe(401);
    expect(startMain).not.toHaveBeenCalled();
  });

  it("returns 500 when the conflict-check start function throws", async () => {
    const startMain = vi.fn((_args: ConflictMainArgs): Promise<void> => {
      throw new Error("Temporal unavailable");
    });
    const app = buildWebhookApp(SECRET, {
      startConflictCheckMain: startMain,
    });
    const res = await postWebhook(app, makePushEvent(), { event: "push" });
    expect(res.status).toBe(500);
  });
});

describe("buildWebhookApp per-PR conflict check", () => {
  it("starts the per-PR conflict check on opened", async () => {
    const calls: ConflictPrCall[] = [];
    const startPr = vi.fn(async (args: ConflictPrArgs) => {
      calls.push([args]);
    });
    const app = buildWebhookApp(SECRET, { startConflictCheckPr: startPr });
    const res = await postWebhook(app, makeBaseEvent({ action: "opened" }));
    expect(res.status).toBe(200);
    expect(startPr).toHaveBeenCalledTimes(1);
    const call = calls[0];
    if (call === undefined) {
      throw new Error("expected one call");
    }
    expect(call[0].prNumber).toBe(42);
    expect(call[0].headSha).toBe("ab".repeat(20));
    expect(call[0].baseRef).toBe("main");
  });

  it("starts the per-PR conflict check on synchronize", async () => {
    const startPr = vi.fn(noopConflictPr);
    const app = buildWebhookApp(SECRET, { startConflictCheckPr: startPr });
    const res = await postWebhook(
      app,
      makeBaseEvent({ action: "synchronize" }),
    );
    expect(res.status).toBe(200);
    expect(startPr).toHaveBeenCalledTimes(1);
  });

  it("starts the per-PR conflict check on edited (covers base-ref changes)", async () => {
    const startPr = vi.fn(noopConflictPr);
    const app = buildWebhookApp(SECRET, { startConflictCheckPr: startPr });
    const res = await postWebhook(app, makeBaseEvent({ action: "edited" }));
    expect(res.status).toBe(200);
    expect(startPr).toHaveBeenCalledTimes(1);
  });

  it("starts the per-PR conflict check even for draft PRs", async () => {
    // Drafts can still conflict with main — paint the status regardless.
    const startPr = vi.fn(noopConflictPr);
    const app = buildWebhookApp(SECRET, { startConflictCheckPr: startPr });
    const res = await postWebhook(
      app,
      makeBaseEvent({ action: "synchronize", draft: true }),
    );
    expect(res.status).toBe(200);
    expect(startPr).toHaveBeenCalledTimes(1);
  });

  it("starts the per-PR conflict check even for bot-authored PRs (Renovate etc.)", async () => {
    const startPr = vi.fn(noopConflictPr);
    const app = buildWebhookApp(SECRET, { startConflictCheckPr: startPr });
    const res = await postWebhook(
      app,
      makeBaseEvent({
        action: "synchronize",
        userType: "Bot",
        authorLogin: "renovate[bot]",
      }),
    );
    expect(res.status).toBe(200);
    expect(startPr).toHaveBeenCalledTimes(1);
  });

  it("does NOT start the per-PR conflict check for closed PRs", async () => {
    const startPr = vi.fn(noopConflictPr);
    const app = buildWebhookApp(SECRET, { startConflictCheckPr: startPr });
    const res = await postWebhook(
      app,
      makeBaseEvent({ action: "closed", merged: true }),
    );
    expect(res.status).toBe(200);
    expect(startPr).not.toHaveBeenCalled();
  });

  it("does NOT fail the webhook delivery when conflict-check start throws", async () => {
    const startPr = vi.fn((_args: ConflictPrArgs): Promise<void> => {
      throw new Error("Temporal unavailable");
    });
    const app = buildWebhookApp(SECRET, { startConflictCheckPr: startPr });
    const res = await postWebhook(app, makeBaseEvent({ action: "opened" }));
    // The failure is captured to Bugsink, not surfaced to GitHub.
    expect(res.status).toBe(200);
    expect(startPr).toHaveBeenCalledTimes(1);
  });
});

describe("buildWebhookApp PR closed", () => {
  it("starts the cancel workflow when a merged PR is closed", async () => {
    const { cancel, cancelCalls, response } = await closedPrScenario(true);
    expect(response.status).toBe(200);
    expect(await response.text()).toContain("cancel started");
    expect(cancel).toHaveBeenCalledTimes(1);
    const call = cancelCalls[0];
    if (call === undefined) {
      throw new Error("expected one cancel call");
    }
    const input = call[0];
    expect(input.owner).toBe("shepherdjerred");
    expect(input.repo).toBe("monorepo");
    expect(input.prNumber).toBe(42);
    expect(input.branch).toBe("feature/foo");
    expect(input.commitSha).toBe("ab".repeat(20));
    expect(input.merged).toBe(true);
  });

  it("starts the cancel workflow when a PR is closed without merging", async () => {
    const { cancel, cancelCalls, response } = await closedPrScenario(false);
    expect(response.status).toBe(200);
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(cancelCalls[0]?.[0].merged).toBe(false);
  });

  it("cancels builds even for bot-authored closed PRs", async () => {
    const cancel = vi.fn(noopCancel);
    const app = buildWebhookApp(SECRET, { startCancel: cancel });
    const res = await postWebhook(
      app,
      makeBaseEvent({
        action: "closed",
        merged: true,
        userType: "Bot",
        authorLogin: "renovate[bot]",
      }),
    );
    expect(res.status).toBe(200);
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it("does not start the cancel workflow for opened PRs", async () => {
    const cancel = vi.fn(noopCancel);
    const app = buildWebhookApp(SECRET, { startCancel: cancel });
    const res = await postWebhook(app, makeBaseEvent({ action: "opened" }));
    expect(res.status).toBe(200);
    expect(cancel).not.toHaveBeenCalled();
  });

  it("returns 500 when the cancel start function throws", async () => {
    const cancel = vi.fn((_input: CancelCiPipelinesInput): Promise<void> => {
      throw new Error("Temporal unavailable");
    });
    const app = buildWebhookApp(SECRET, { startCancel: cancel });
    const res = await postWebhook(
      app,
      makeBaseEvent({ action: "closed", merged: true }),
    );
    expect(res.status).toBe(500);
  });
});

describe("buildWebhookApp PR code review orchestration", () => {
  it("gates both child checks on signed, same-repository stack membership", async () => {
    const startCodeReviewPr = vi.fn(noopConflictPr);
    const startConflictCheckPr = vi.fn(noopConflictPr);
    const app = buildWebhookApp(SECRET, {
      startCodeReviewPr,
      startConflictCheckPr,
    });
    const event = makeBaseEvent();
    const stack = {
      number: 42,
      size: 15,
      position: 15,
      base: { ref: "main", sha: "a".repeat(40) },
    };
    const stacked = (membership: unknown, repo = 1) => ({
      ...event,
      pull_request: {
        ...event.pull_request,
        base: { ...event.pull_request.base, ref: "parent", repo: { id: 1 } },
        head: { ...event.pull_request.head, repo: { id: repo } },
        stack: membership,
      },
    });
    for (const invalid of [
      stacked(null),
      stacked(stack, 2),
      stacked({ ...stack, size: 16 }),
      stacked({ ...stack, position: 16 }),
      stacked({ ...stack, base: { ...stack.base, ref: "other" } }),
    ]) {
      const response = await postWebhook(app, invalid);
      expect(response.status).toBe(200);
    }
    expect(startCodeReviewPr).not.toHaveBeenCalled();
    expect(startConflictCheckPr).not.toHaveBeenCalledWith(
      expect.objectContaining({ baseRef: "main" }),
    );
    const response = await postWebhook(app, stacked(stack));
    expect(response.status).toBe(200);
    startConflictCheckPr.mockClear();
    await postWebhook(app, { ...stacked(stack), action: "ready_for_review" });
    expect(startConflictCheckPr).toHaveBeenCalledTimes(1);
    for (const start of [startCodeReviewPr, startConflictCheckPr]) {
      expect(start).toHaveBeenLastCalledWith(
        expect.objectContaining({
          prNumber: 42,
          baseRef: "main",
          headSha: event.pull_request.head.sha,
        }),
      );
    }
  });

  it("starts code review when a ready PR is opened targeting main", async () => {
    const startCodeReviewPr = vi.fn(
      (_args: CodeReviewPrStartArgs): Promise<void> => RESOLVED,
    );
    const app = buildWebhookApp(SECRET, { startCodeReviewPr });
    const res = await postWebhook(
      app,
      makeBaseEvent({ action: "opened", draft: false }),
    );
    expect(res.status).toBe(200);
    expect(startCodeReviewPr).toHaveBeenCalledTimes(1);
    expect(startCodeReviewPr).toHaveBeenCalledWith({
      owner: "shepherdjerred",
      repo: "monorepo",
      prNumber: 42,
      headSha: "ab".repeat(20),
      baseRef: "main",
    });
  });

  it("ignores opened draft PRs", async () => {
    const startCodeReviewPr = vi.fn(
      (_args: CodeReviewPrStartArgs): Promise<void> => RESOLVED,
    );
    const app = buildWebhookApp(SECRET, { startCodeReviewPr });
    const res = await postWebhook(
      app,
      makeBaseEvent({ action: "opened", draft: true }),
    );
    expect(res.status).toBe(200);
    expect(startCodeReviewPr).not.toHaveBeenCalled();
  });

  it("starts code review on ready_for_review and synchronize", async () => {
    const startCodeReviewPr = vi.fn(
      (_args: CodeReviewPrStartArgs): Promise<void> => RESOLVED,
    );
    const app = buildWebhookApp(SECRET, { startCodeReviewPr });

    const readyRes = await postWebhook(
      app,
      makeBaseEvent({ action: "ready_for_review", draft: false }),
    );
    expect(readyRes.status).toBe(200);

    const syncRes = await postWebhook(
      app,
      makeBaseEvent({
        action: "synchronize",
        draft: false,
        headSha: "cd".repeat(20),
      }),
    );
    expect(syncRes.status).toBe(200);
    expect(startCodeReviewPr).toHaveBeenCalledTimes(2);
    expect(startCodeReviewPr).toHaveBeenLastCalledWith(
      expect.objectContaining({ headSha: "cd".repeat(20) }),
    );
  });

  it("stops code review on converted_to_draft", async () => {
    const stopCodeReviewPr = vi.fn(
      (_args: CodeReviewPrStopArgs): Promise<void> => RESOLVED,
    );
    const app = buildWebhookApp(SECRET, { stopCodeReviewPr });
    const res = await postWebhook(
      app,
      makeBaseEvent({ action: "converted_to_draft", draft: true }),
    );
    expect(res.status).toBe(200);
    expect(stopCodeReviewPr).toHaveBeenCalledTimes(1);
    expect(stopCodeReviewPr).toHaveBeenCalledWith({
      owner: "shepherdjerred",
      repo: "monorepo",
      prNumber: 42,
      headSha: "ab".repeat(20),
      reason: "pull_request.converted_to_draft",
    });
  });

  it("stops code review alongside handleClosedPr when a PR is closed", async () => {
    const stopCodeReviewPr = vi.fn(
      (_args: CodeReviewPrStopArgs): Promise<void> => RESOLVED,
    );
    const cancel = vi.fn(noopCancel);
    const app = buildWebhookApp(SECRET, {
      startCancel: cancel,
      stopCodeReviewPr,
    });
    const res = await postWebhook(
      app,
      makeBaseEvent({ action: "closed", merged: true }),
    );
    expect(res.status).toBe(200);
    expect(stopCodeReviewPr).toHaveBeenCalledTimes(1);
    expect(stopCodeReviewPr).toHaveBeenCalledWith({
      owner: "shepherdjerred",
      repo: "monorepo",
      prNumber: 42,
      headSha: "ab".repeat(20),
      reason: "pull_request.closed",
    });
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it("starts head-scoped runs with USE_EXISTING and signals recheckReview on stop", async () => {
    const start = vi.fn(async () => ({}));
    const signal = vi.fn(async () => {
      throw new WorkflowNotFoundError(
        "not found",
        `pr-code-review/shepherdjerred/monorepo/42/${"ab".repeat(20)}`,
        undefined,
      );
    });
    const clientStub: WebhookCodeReviewTemporalClient = {
      workflow: {
        start,
        getHandle: () => ({ signal }),
      },
    };

    await startPrCodeReviewFromWebhook(clientStub, {
      owner: "shepherdjerred",
      repo: "monorepo",
      prNumber: 42,
      headSha: "ab".repeat(20),
      baseRef: "main",
    });
    expect(start).toHaveBeenCalledWith(
      "prCodeReviewWorkflow",
      expect.objectContaining({
        workflowId: `pr-code-review/shepherdjerred/monorepo/42/${"ab".repeat(20)}`,
        workflowIdReusePolicy: WorkflowIdReusePolicy.ALLOW_DUPLICATE,
        workflowIdConflictPolicy: WorkflowIdConflictPolicy.USE_EXISTING,
      }),
    );

    await expect(
      stopPrCodeReviewFromWebhook(clientStub, {
        owner: "shepherdjerred",
        repo: "monorepo",
        prNumber: 42,
        headSha: "ab".repeat(20),
        reason: "pull_request.closed",
      }),
    ).resolves.toBeUndefined();
    expect(signal).toHaveBeenCalledWith("recheckReview");
  });
});
