import { describe, expect, test, vi, onTestFinished } from "vitest";

import {
  EXIT_TRANSIENT,
  isTransientError,
  runMain,
  stripAnsi,
} from "./transient.ts";
import { TransientError } from "./transient-error.ts";

describe("isTransientError", () => {
  test.each([
    // GitHub GraphQL 500 envelope (release-please, build 5809)
    "Request failed due to following response errors:\n - Something went wrong while executing your query on 2026-07-19T18:47:15Z.",
    // kyverno admission webhook flap surfaced through an ArgoCD sync operation
    'Sync operation Failed for apps: Internal error occurred: failed calling webhook "validate.kyverno.svc-fail": Post "https://kyverno-svc.kyverno.svc:443/validate/fail?timeout=10s": dial tcp 10.98.143.55:443: connect: connection refused',
    "HTTP 502 Bad Gateway",
    "503 Service Unavailable",
    "Gateway Timeout",
    // Helm's upstream error spelling from argocd-helm-render.test.ts.
    "504 Gateway Time-out",
    "npm token introspection failed (page 1): HTTP 504 Gateway Timeout",
    "npm token introspection failed (page 1): HTTP 507 Insufficient Storage",
    "Unable to connect. Is the computer able to access the url?",
    "Failed to open socket",
    "read tcp: connection reset by peer",
    "getaddrinfo EAI_AGAIN api.github.com",
    "fetch failed: ECONNRESET",
    "net/http: TLS handshake timeout",
    // Go's lowercase TLS handshake variant (distinct from "TLS handshake").
    'Get "https://ghcr.io/v2/": remote error: tls: handshake failure',
    "Error: 500 Internal Server Error",
    "You have exceeded a secondary rate limit",
    // Reverse-proxy 5xx page that reports "Proxy Error" without a numeric code.
    "The proxy server received an invalid response. Proxy Error",
    // Go net i/o timeout (distinct from the ETIMEDOUT errno spelling).
    "read tcp 10.0.0.5:51234->140.82.113.3:443: i/o timeout",
    // Node/libuv connect timeout errno.
    "connect ETIMEDOUT 140.82.113.3:443",
    // OpenTofu provider timeout diagnostics from the main Tofu lane.
    "context deadline exceeded",
    "Client.Timeout exceeded while awaiting headers",
    // DNS resolution flap (getaddrinfo temporary failure).
    "curl: (6) Could not resolve host: temporary failure in name resolution",
    // ArgoCD code 9: an overlapping sync op still holds the app (build 6296).
    'Sync failed: HTTP 400 Bad Request\n{"error":"another operation is already in progress","code":9,"message":"another operation is already in progress"}',
    // Bun's fetch transport failure, surfaced through octokit as a synthetic
    // 500 with no body — the only 5xx signature is the colored `status: 500`
    // below, so the message itself has to classify (build 9421).
    "GitHubAPIError: The socket connection was closed unexpectedly. For more information, pass `verbose: true` in the second argument to fetch()",
  ])("transient: %s", (message) => {
    expect(isTransientError(new Error(message))).toBe(true);
  });

  test.each([
    // A missing chart/image/tag is a bad pin, never retryable.
    "failed to fetch https://charts.example.com/foo-1.2.3.tgz : 404 Not Found",
    "ghcr.io/tbxark/mcp-proxy@sha256:abc: not found",
    // Logical failures.
    "Sync operation Failed for apps: template validation error",
    "version commit-back PR number is empty",
    "Command failed (exit 1): tofu apply",
    "lockfile had changes, but lockfile is frozen",
    // Source locations in an Error stack are not HTTP status codes.
    "logical readiness failure\n    at reconcile (argocd.ts:515:11)",
  ])("not transient: %s", (message) => {
    expect(isTransientError(new Error(message))).toBe(false);
  });

  test("classifies a colorized 5xx the same as a plain one", () => {
    // Byte-for-byte from build 9421's release-please stderr, where Bun colored
    // the octokit dump: the escapes split `status: 500` into four fragments.
    const esc = String.fromCodePoint(0x1b);
    const colored = `  status${esc}[0m${esc}[2m:${esc}[0m ${esc}[0m${esc}[33m500${esc}[0m${esc}[0m${esc}[2m,${esc}[0m`;
    expect(colored).toContain(esc);
    expect(stripAnsi(colored)).toBe("  status: 500,");
    expect(isTransientError(new Error(colored))).toBe(true);
  });

  test("stripping color does not make a logical failure retryable", () => {
    const esc = String.fromCodePoint(0x1b);
    expect(
      isTransientError(
        new Error(`${esc}[31mThe command exited with status 1${esc}[0m`),
      ),
    ).toBe(false);
    // A source location is still not an HTTP status once the color is gone.
    expect(
      isTransientError(
        new Error(`${esc}[2m    at reconcile (argocd.ts:500:11)${esc}[0m`),
      ),
    ).toBe(false);
  });

  test("handles non-Error values", () => {
    expect(isTransientError("ECONNREFUSED")).toBe(true);
    expect(isTransientError("plain failure")).toBe(false);
    expect(isTransientError(null)).toBe(false);
  });

  test("recognizes an explicit TransientError regardless of message", () => {
    // The caller already classified this as transient even if its diagnostic
    // does not match the general pattern; the brand must make runMain report it as transient.
    expect(
      isTransientError(new TransientError("context deadline exceeded")),
    ).toBe(true);
    expect(isTransientError(new TransientError("no pattern match here"))).toBe(
      true,
    );
  });

  test("recognizes Bun transport codes through the cause chain", () => {
    expect(
      isTransientError({
        code: "FetchFailed",
        cause: { code: "ConnectionRefused" },
      }),
    ).toBe(true);
    expect(
      isTransientError({
        message: "request rejected",
        cause: { code: "ValidationFailed" },
      }),
    ).toBe(false);
  });
});

class ExitSignal extends Error {
  constructor(readonly code: number) {
    super(`exit ${code.toString()}`);
  }
}

function throwExit(code: number): never {
  throw new ExitSignal(code);
}

describe("runMain", () => {
  test("returns when main succeeds", async () => {
    let completed = false;
    await runMain(async () => {
      completed = true;
    }, throwExit);
    expect(completed).toBe(true);
  });

  test("a transient exit distinguishes a failure without promising another attempt", async () => {
    const report = vi.spyOn(console, "error").mockImplementation(vi.fn());
    onTestFinished(() => report.mockRestore());
    await expect(
      runMain(async () => {
        throw new TransientError("offline");
      }, throwExit),
    ).rejects.toEqual(new ExitSignal(EXIT_TRANSIENT));
    expect(report).toHaveBeenLastCalledWith(
      "Transient failure (exit 34). Only steps configured to retry will run again.",
    );
  });

  const classifiedFailures: [Error, number][] = [
    [new TransientError("registry unavailable"), EXIT_TRANSIENT],
    [new Error("invalid image pin"), 1],
  ];

  test.each(classifiedFailures)(
    "maps classified failures to exit status %#",
    async (error, code) => {
      await expect(
        runMain(async () => {
          throw error;
        }, throwExit),
      ).rejects.toEqual(new ExitSignal(code));
    },
  );
});
