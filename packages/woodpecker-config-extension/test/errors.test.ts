import { Hono } from "hono";
import { afterEach, describe, expect, test, vi } from "vitest";
import { MERGE_RELEASE } from "@shepherdjerred/ops-model/merge-release.ts";
import { createApp } from "#src/app.ts";
import {
  MergeTrainRejectedError,
  parseSignedPayload,
  registerErrorBoundary,
  StackSelectionRejectedError,
  StackSelectionSupersededError,
  UpstreamLookupError,
} from "#src/errors.ts";
import {
  lastCommitWithSuccessfulWorkflows,
  lastSuccessfulCommit,
} from "#src/woodpecker-api.ts";
import { TEST_IMAGES } from "#test-identity";
import {
  createSignedConfigRequest,
  createTestSigningKeyPair,
  TEST_CATALOG_JSON,
} from "#test-signed-request";

const { publicKey, privateKey } = createTestSigningKeyPair();
const MERGE_BOT =
  MERGE_RELEASE.stage === "prepared"
    ? "shepherdjerred-merge[bot]"
    : MERGE_RELEASE.appLogin;

function networkFailure(): Promise<Response> {
  return Promise.reject(new TypeError("Unable to connect"));
}

function captureWarnings(): string[] {
  const warnings: string[] = [];
  vi.spyOn(console, "warn").mockImplementation((value: unknown) => {
    warnings.push(String(value));
  });
  return warnings;
}

afterEach(() => {
  vi.restoreAllMocks();
});

function createErrorTestApp(
  overrides: Partial<Parameters<typeof createApp>[0]> = {},
) {
  const reported: unknown[] = [];
  const app = createApp({
    reportError: (error) => reported.push(error),
    publicKey: () => Promise.resolve(publicKey),
    trustedGateImage: TEST_IMAGES.base,
    imageFetcher: (file) =>
      Promise.resolve(
        file.endsWith("catalog.json")
          ? TEST_CATALOG_JSON
          : `sha256:${"a".repeat(64)}`,
      ),
    compareChangedFiles: () => Promise.resolve(undefined),
    changedBase: () => Promise.resolve(undefined),
    verifyBase: () => Promise.resolve(undefined),
    imageReleaseBase: () => Promise.resolve(undefined),
    ...overrides,
  });
  return { app, reported };
}

describe("configuration errors", () => {
  test("rejects malformed JSON without treating it as a service failure", () => {
    expect(parseSignedPayload("{")).toBeUndefined();
    expect(parseSignedPayload('{"key":1}')).toEqual({ key: 1 });
  });

  test("reports unexpected failures without exposing their details", async () => {
    const reported: unknown[] = [];
    const app = new Hono();
    registerErrorBoundary(app, (error) => reported.push(error));
    app.get("/failure", () => {
      throw new Error("private diagnostic");
    });
    const response = await app.request("/failure");
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: "internal server error" });
    expect(reported).toHaveLength(1);
  });

  test("reports an unavailable upstream but not a policy answer", async () => {
    const warnings = captureWarnings();
    const reported: unknown[] = [];
    const app = new Hono();
    registerErrorBoundary(app, (error, context) =>
      reported.push([String(error), context]),
    );
    app.get("/superseded", () => {
      throw new StackSelectionSupersededError("head changed");
    });
    app.get("/rejected-stack", () => {
      throw new StackSelectionRejectedError("Untrusted GitHub stack member");
    });
    app.get("/rejected-train", () => {
      throw new MergeTrainRejectedError("merge-train selection is unavailable");
    });
    app.get("/upstream", () => {
      throw new UpstreamLookupError("github", "GitHub HTTP 503", {
        status: 503,
      });
    });

    const superseded = await app.request("/superseded");
    expect(superseded.status).toBe(200);
    expect(await superseded.json()).toEqual({ configs: [] });

    const rejectedStack = await app.request("/rejected-stack");
    expect(rejectedStack.status).toBe(403);
    expect(await rejectedStack.json()).toEqual({
      error: "Untrusted GitHub stack member",
    });

    const rejectedTrain = await app.request("/rejected-train");
    expect(rejectedTrain.status).toBe(403);
    expect(await rejectedTrain.json()).toEqual({
      error: "merge-train selection is unavailable",
    });

    const upstream = await app.request("/upstream");
    expect(upstream.status).toBe(503);
    expect(await upstream.json()).toEqual({
      error: "upstream service unavailable",
    });

    expect(reported).toEqual([
      [
        "UpstreamLookupError: GitHub HTTP 503",
        {
          method: "GET",
          route: "/upstream",
          operation: "upstream-lookup",
          upstream: "github",
          upstreamStatus: 503,
        },
      ],
    ]);
    expect(warnings).toHaveLength(4);
  });
});

describe("HTTP error handling for stack, merge-train, and upstream failures", () => {
  test("superseded stack head returns HTTP 200 empty configs with warn log and no Sentry report", async () => {
    const warnings = captureWarnings();
    const { app, reported } = createErrorTestApp({
      stackSelection: () =>
        Promise.reject(
          new StackSelectionSupersededError(
            "GitHub stack and signed PR head do not match",
          ),
        ),
    });

    const response = await app.request(
      await createSignedConfigRequest(privateKey, {
        branch: "parent",
        ref: "refs/pull/42/head",
        refspec: "top:parent",
      }),
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ configs: [] });
    expect(reported).toHaveLength(0);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("stack_selection_superseded");
  });

  test("untrusted stack ancestor returns HTTP 403 with warn log and no Sentry report", async () => {
    const warnings = captureWarnings();
    const { app, reported } = createErrorTestApp({
      stackSelection: () =>
        Promise.reject(
          new StackSelectionRejectedError("Untrusted GitHub stack member"),
        ),
    });

    const response = await app.request(
      await createSignedConfigRequest(privateKey, {
        branch: "parent",
        ref: "refs/pull/42/head",
        refspec: "top:parent",
      }),
    );

    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({
      error: "Untrusted GitHub stack member",
    });
    expect(reported).toHaveLength(0);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("pipeline_rejected");
  });

  test("unavailable merge-train selection returns HTTP 403 with no Sentry report", async () => {
    const warnings = captureWarnings();
    const { app, reported } = createErrorTestApp({
      mergeTrainSelection: () => Promise.resolve(undefined),
    });

    const response = await app.request(
      await createSignedConfigRequest(privateKey, {
        event: "push",
        branch: "merge-train/MT-42-a1",
        ref: "refs/heads/merge-train/MT-42-a1",
        refspec: "",
        author: MERGE_BOT,
        sender: MERGE_BOT,
      }),
    );

    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({
      error: "merge-train selection is unavailable",
    });
    expect(reported).toHaveLength(0);
    expect(warnings).toHaveLength(1);
  });

  test("non-PR ref skips stackSelection instead of throwing HTTP 500", async () => {
    const stackSelection = vi.fn(() => Promise.resolve(undefined));
    const { app, reported } = createErrorTestApp({ stackSelection });

    const response = await app.request(
      await createSignedConfigRequest(privateKey, {
        event: "pull_request",
        branch: "parent",
        ref: "refs/heads/feature",
        refspec: "feature:parent",
      }),
    );

    expect(response.status).toBe(200);
    expect(stackSelection).not.toHaveBeenCalled();
    expect(reported).toHaveLength(0);
  });

  test("transient GitHub and Woodpecker API failures return HTTP 503 and are reported once", async () => {
    const warnings = captureWarnings();

    const githubDown = createErrorTestApp({
      stackSelection: () =>
        Promise.reject(
          new UpstreamLookupError(
            "github",
            "GitHub stack lookup failed with HTTP 502",
            { status: 502 },
          ),
        ),
    });
    const githubResponse = await githubDown.app.request(
      await createSignedConfigRequest(privateKey, {
        branch: "parent",
        ref: "refs/pull/42/head",
        refspec: "top:parent",
      }),
    );
    expect(githubResponse.status).toBe(503);
    expect(await githubResponse.json()).toEqual({
      error: "upstream service unavailable",
    });
    expect(githubDown.reported).toHaveLength(1);

    const woodpeckerDown = createErrorTestApp({
      changedBase: (repoId, branch) =>
        lastSuccessfulCommit(repoId, branch, {
          baseUrl: "https://woodpecker.example.com",
          token: "t",
          fetchImpl: networkFailure,
        }),
      verifyBase: (repoId, branch) =>
        lastCommitWithSuccessfulWorkflows(repoId, branch, ["verify"], {
          baseUrl: "https://woodpecker.example.com",
          token: "t",
          fetchImpl: networkFailure,
        }),
    });
    const woodpeckerResponse = await woodpeckerDown.app.request(
      await createSignedConfigRequest(privateKey, {
        event: "push",
        branch: "main",
        ref: "refs/heads/main",
        refspec: "",
      }),
    );
    expect(woodpeckerResponse.status).toBe(503);
    expect(await woodpeckerResponse.json()).toEqual({
      error: "upstream service unavailable",
    });
    expect(woodpeckerDown.reported).toHaveLength(1);
    expect(warnings).toHaveLength(2);
    expect(warnings[0]).toContain("upstream_lookup_failed");
    expect(warnings[1]).toContain("upstream_lookup_failed");
  });
});
