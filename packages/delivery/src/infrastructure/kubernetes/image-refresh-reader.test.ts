import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  createImageRefreshReader,
  isAuthoritativeKubernetesNotFound,
} from "./image-refresh-reader.ts";

const https = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock("node:https", () => https);

type Answer = { status: number; body: string } | { error: Error } | "silence";

/** Answers the next Kubernetes request the way a real client request would. */
function kubernetesAnswers(answer: Answer) {
  https.request.mockImplementationOnce(
    (_url: URL, _options: unknown, onResponse: (response: unknown) => void) => {
      const child = Object.assign(new PassThrough(), {
        destroy(error: Error) {
          child.emit("error", error);
          child.emit("close");
        },
        end() {
          if (answer === "silence") return;
          if ("error" in answer) {
            child.destroy(answer.error);
            return;
          }
          const response = Object.assign(new PassThrough(), {
            statusCode: answer.status,
          });
          onResponse(response);
          response.end(answer.body);
          child.emit("close");
        },
      });
      return child;
    },
  );
}

describe("createImageRefreshReader", () => {
  let directory: string;
  beforeEach(async () => {
    directory = await mkdtemp(path.join(tmpdir(), "image-refresh-reader-"));
    await writeFile(path.join(directory, "token"), "test-token");
    await writeFile(path.join(directory, "ca.crt"), "test-ca");
    vi.spyOn(console, "error").mockReturnValue();
  });
  afterEach(async () => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    await rm(directory, { recursive: true });
  });

  const readJob = () =>
    createImageRefreshReader(directory).readJob(
      "delivery-image-refresh-jobs",
      "delivery-refresh-abc",
    );

  test("returns the resource Kubernetes answers", async () => {
    kubernetesAnswers({ status: 200, body: '{"kind":"Job"}' });
    expect(await readJob()).toEqual({ kind: "Job" });
  });

  test.each<[string, Answer]>([
    ["HTTP 503", { status: 503, body: "" }],
    ["HTTP 429", { status: 429, body: "" }],
    [
      "a refused connection",
      { error: Object.assign(new Error("refused"), { code: "ECONNREFUSED" }) },
    ],
  ])("%s is UNAVAILABLE, so settlement may retry", async (_name, answer) => {
    kubernetesAnswers(answer);
    await expect(readJob()).rejects.toMatchObject({ code: "UNAVAILABLE" });
  });

  test("a read that times out is UNAVAILABLE and logged without its token", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    kubernetesAnswers("silence");
    const read = expect(readJob()).rejects.toMatchObject({
      code: "UNAVAILABLE",
    });
    await vi.waitFor(() => {
      expect(vi.getTimerCount()).toBe(1);
    });
    vi.advanceTimersByTime(5000);
    await read;
    const logged = JSON.stringify(vi.mocked(console.error).mock.calls);
    expect(logged).toContain("delivery_kubernetes_read_failed");
    expect(logged).not.toContain("test-token");
  });

  test.each([401, 403, 404])(
    "HTTP %i stays a refusal",
    async (status: number) => {
      kubernetesAnswers({ status, body: "" });
      await expect(readJob()).rejects.toMatchObject({ code: "PAUSED" });
    },
  );
});

describe("isAuthoritativeKubernetesNotFound", () => {
  test("accepts an authoritative Kubernetes batch/v1 Job NotFound Status for the requested name", () => {
    const body = JSON.stringify({
      kind: "Status",
      apiVersion: "v1",
      metadata: {},
      status: "Failure",
      message: 'jobs.batch "delivery-refresh-abc" not found',
      reason: "NotFound",
      details: {
        name: "delivery-refresh-abc",
        group: "batch",
        kind: "jobs",
      },
      code: 404,
    });
    expect(
      isAuthoritativeKubernetesNotFound(body, "job", "delivery-refresh-abc"),
    ).toBe(true);
    expect(
      isAuthoritativeKubernetesNotFound(body, "job", "delivery-refresh-other"),
    ).toBe(false);
    expect(
      isAuthoritativeKubernetesNotFound(body, "pod", "delivery-refresh-abc"),
    ).toBe(false);
  });

  test("accepts an authoritative Kubernetes v1 Pod NotFound Status for the requested name", () => {
    const body = JSON.stringify({
      kind: "Status",
      apiVersion: "v1",
      metadata: {},
      status: "Failure",
      message: 'pods "delivery-refresh-abc-h9kq9" not found',
      reason: "NotFound",
      details: {
        name: "delivery-refresh-abc-h9kq9",
        kind: "pods",
      },
      code: 404,
    });
    expect(
      isAuthoritativeKubernetesNotFound(
        body,
        "pod",
        "delivery-refresh-abc-h9kq9",
      ),
    ).toBe(true);
    expect(
      isAuthoritativeKubernetesNotFound(
        body,
        "job",
        "delivery-refresh-abc-h9kq9",
      ),
    ).toBe(false);
  });

  test("rejects non-Status, proxy HTML, wrong group, or missing-details 404 bodies", () => {
    expect(
      isAuthoritativeKubernetesNotFound(
        "404 page not found",
        "job",
        "delivery-refresh-abc",
      ),
    ).toBe(false);
    expect(
      isAuthoritativeKubernetesNotFound(
        JSON.stringify({
          kind: "Status",
          apiVersion: "v1",
          status: "Failure",
          reason: "NotFound",
          code: 404,
        }),
        "job",
        "delivery-refresh-abc",
      ),
    ).toBe(false);
    expect(
      isAuthoritativeKubernetesNotFound(
        JSON.stringify({
          kind: "Status",
          apiVersion: "v1",
          status: "Failure",
          reason: "NotFound",
          details: { name: "delivery-refresh-abc", kind: "jobs" },
          code: 404,
        }),
        "job",
        "delivery-refresh-abc",
      ),
    ).toBe(false);
    expect(
      isAuthoritativeKubernetesNotFound(
        JSON.stringify({
          kind: "Status",
          apiVersion: "v1",
          status: "Failure",
          reason: "Forbidden",
          details: {
            name: "delivery-refresh-abc",
            group: "batch",
            kind: "jobs",
          },
          code: 404,
        }),
        "job",
        "delivery-refresh-abc",
      ),
    ).toBe(false);
  });
});
