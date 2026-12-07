import { afterEach, describe, expect, test, vi } from "vitest";
import { GitHubRateLimitError } from "@shepherdjerred/code-review/github-request";
import {
  isRetriableSnapshotError,
  readThroughQuota,
  waitFor,
  waitForCi,
  type WaitDependencies,
} from "#lib/ci/wait/wait.ts";
import { WoodpeckerHttpError } from "#lib/woodpecker/ci.ts";
import { ciFixture, pendingCi, CI_HEAD } from "./fixtures.ts";

function subscription(
  signal: AbortSignal,
  connected: () => void,
): Promise<void> {
  connected();
  return new Promise((resolve) => {
    signal.addEventListener(
      "abort",
      () => {
        resolve();
      },
      { once: true },
    );
  });
}

function dependencies(
  snapshot: WaitDependencies["snapshot"],
): WaitDependencies {
  return {
    snapshot,
    heartbeat: vi.fn(),
    subscribe: (signal, _wake, connected) => subscription(signal, connected),
  };
}

describe("foreground CI wait", () => {
  test("subscribes before reading and force-refreshes a ready candidate", async () => {
    const order: string[] = [];
    const deps = dependencies(async (_signal, force) => {
      order.push(force ? "final" : "snapshot");
      return ciFixture();
    });
    deps.subscribe = (signal, _wake, connected) => {
      order.push("subscribe");
      return subscription(signal, connected);
    };
    const result = await waitForCi(
      { head: CI_HEAD, until: "first-failure" },
      deps,
    );
    expect(result.verdict.outcome).toBe("ready");
    expect(order).toEqual(["subscribe", "snapshot", "final"]);
  });
  test("events wake a pending wait and subscription is closed at completion", async () => {
    let wake: (() => void) | undefined;
    let aborted = false;
    let calls = 0;
    const deps = dependencies(async () => {
      calls++;
      if (calls === 1) {
        queueMicrotask(() => {
          wake?.();
        });
        return pendingCi();
      }
      return ciFixture();
    });
    deps.subscribe = (signal, notify, connected) => {
      wake = notify;
      signal.addEventListener("abort", () => {
        aborted = true;
      });
      return subscription(signal, connected);
    };
    const result = await waitForCi(
      { head: CI_HEAD, until: "first-failure" },
      deps,
    );
    expect(result.verdict.outcome).toBe("ready");
    expect(aborted).toBe(true);
    expect(calls).toBe(3);
  });
  test("returns an early failure without waiting for sibling workflows", async () => {
    const snapshot = pendingCi();
    snapshot.pipeline?.workflows.push({ name: "lint", state: "failure" });
    const read = vi.fn<WaitDependencies["snapshot"]>(async () => snapshot);
    const result = await waitForCi(
      { head: CI_HEAD, until: "first-failure" },
      dependencies(read),
    );
    expect(result.verdict.outcome).toBe("failure");
    // The failure is confirmed on one forced read, not after siblings finish.
    expect(read.mock.calls.map(([, force]) => force)).toEqual([false, true]);
  });
  test("a terminal verdict from a forced read is reported without another read", async () => {
    const snapshot = pendingCi();
    snapshot.pipeline?.workflows.push({ name: "lint", state: "failure" });
    snapshot.githubFresh = true;
    const read = vi.fn(async () => snapshot);
    const result = await waitForCi(
      { head: CI_HEAD, until: "first-failure" },
      dependencies(read),
    );
    expect(result.verdict.outcome).toBe("failure");
    expect(read).toHaveBeenCalledTimes(1);
  });
  test("a failure seen with reused GitHub state yields to what a forced read shows", async () => {
    // Woodpecker reports the old head's pipeline killed, but the reused
    // GitHub half predates the push; the forced read reports the new head.
    const killed = pendingCi();
    killed.githubFresh = false;
    if (killed.pipeline !== null) killed.pipeline.status = "killed";
    const pushed = pendingCi();
    pushed.githubFresh = true;
    pushed.pr.head.sha = "c".repeat(40);
    const read = vi
      .fn<WaitDependencies["snapshot"]>()
      .mockResolvedValueOnce(killed)
      .mockResolvedValue(pushed);
    const result = await waitForCi(
      { head: CI_HEAD, until: "first-failure" },
      dependencies(read),
    );
    expect(result.verdict.outcome).toBe("head_changed");
    expect(read.mock.calls.map(([, force]) => force)).toEqual([false, true]);
  });
  test("an event burst coalesces into one snapshot per gap", async () => {
    let wake: (() => void) | undefined;
    let calls = 0;
    const deps = dependencies(async () => {
      calls++;
      if (calls === 1)
        queueMicrotask(() => {
          for (let index = 0; index < 20; index++) wake?.();
        });
      if (calls === 2)
        queueMicrotask(() => {
          for (let index = 0; index < 20; index++) wake?.();
        });
      return calls < 3 ? pendingCi() : ciFixture();
    });
    deps.subscribe = (signal, notify, connected) => {
      wake = notify;
      return subscription(signal, connected);
    };
    const started = Date.now();
    const result = await waitForCi(
      { head: CI_HEAD, until: "first-failure", eventGapMs: 50 },
      deps,
    );
    expect(result.verdict.outcome).toBe("ready");
    // Initial read, one per burst, then the forced final read.
    expect(calls).toBe(4);
    // The second burst waited out the gap after the first.
    expect(Date.now() - started).toBeGreaterThanOrEqual(45);
  });
  test("requested deadline reports timeout rather than CI failure", async () => {
    const deps = dependencies(async () => pendingCi());
    const result = await waitForCi(
      { head: CI_HEAD, until: "first-failure", timeoutMs: 20 },
      deps,
    );
    expect(result.verdict.outcome).toBe("timeout");
    expect(result.snapshot?.pipeline?.status).toBe("running");
  });
  test("final read catches head movement", async () => {
    const final = ciFixture();
    final.pr.head.sha = "c".repeat(40);
    const read = vi
      .fn()
      .mockResolvedValueOnce(ciFixture())
      .mockResolvedValue(final);
    const result = await waitForCi(
      { head: CI_HEAD, until: "first-failure" },
      dependencies(read),
    );
    expect(result.verdict.outcome).toBe("head_changed");
  });
  test("base and rerun changes require another stable final read", async () => {
    const changed = ciFixture();
    changed.pr.base.sha = "c".repeat(40);
    if (changed.pipeline !== null) changed.pipeline.rerun_count = 1;
    const read = vi
      .fn()
      .mockResolvedValueOnce(ciFixture())
      .mockResolvedValue(changed);
    const result = await waitForCi(
      { head: CI_HEAD, until: "first-failure", pollMs: 1 },
      dependencies(read),
    );
    expect(result.verdict.outcome).toBe("ready");
    expect(read).toHaveBeenCalledTimes(4);
  });
  test("cancellation aborts work and does not turn into timeout", async () => {
    const controller = new AbortController();
    const deps = dependencies(async () => {
      queueMicrotask(() => {
        controller.abort(new Error("interrupted"));
      });
      return pendingCi();
    });
    await expect(
      waitForCi(
        { head: CI_HEAD, until: "first-failure", signal: controller.signal },
        deps,
      ),
    ).rejects.toThrow("interrupted");
    await expect(
      waitForCi(
        { head: CI_HEAD, until: "first-failure", signal: controller.signal },
        deps,
      ),
    ).rejects.toThrow("interrupted");
  });
  test("fatal event contract errors surface even during snapshot collection", async () => {
    let fatal: ((error: unknown) => void) | undefined;
    const deps = dependencies(async () => {
      fatal?.(new Error("invalid event"));
      return ciFixture();
    });
    deps.subscribe = (signal, _wake, connected, fail) => {
      fatal = fail;
      return subscription(signal, connected);
    };
    await expect(
      waitForCi({ head: CI_HEAD, until: "first-failure" }, deps),
    ).rejects.toThrow("invalid event");
  });
});

function exhausted(resumeAt: number): GitHubRateLimitError {
  return new GitHubRateLimitError("/repos/o/r/pulls/1", {
    status: 403,
    resource: "core",
    limit: 5000,
    used: 5000,
    remaining: 0,
    resetAt: new Date(resumeAt),
    retryAfterSeconds: null,
  });
}

describe("GitHub rate limits during a wait", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  test("waits for the reset and keeps polling instead of failing", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0);
    let calls = 0;
    const deps = dependencies(async () => {
      calls++;
      if (calls === 1) throw exhausted(Date.now());
      return ciFixture();
    });
    const rateLimited = vi.fn();
    deps.rateLimited = rateLimited;
    const result = await waitForCi(
      { head: CI_HEAD, until: "first-failure" },
      deps,
    );
    expect(result.verdict.outcome).toBe("ready");
    expect(rateLimited).toHaveBeenCalledTimes(1);
    expect(rateLimited.mock.calls[0]?.[0]).toBeInstanceOf(GitHubRateLimitError);
  });

  test("a reset beyond the requested deadline reports timeout", async () => {
    const deps = dependencies(async () => {
      throw exhausted(Date.now() + 3_600_000);
    });
    const result = await waitForCi(
      { head: CI_HEAD, until: "first-failure", timeoutMs: 20 },
      deps,
    );
    expect(result.verdict.outcome).toBe("timeout");
  });

  test("other GitHub failures still end the wait", async () => {
    const deps = dependencies(async () => {
      throw new Error("GitHub request failed (404): /repos/o/r/pulls/1");
    });
    await expect(
      waitForCi({ head: CI_HEAD, until: "first-failure" }, deps),
    ).rejects.toThrow("404");
  });
});

function snapshotTimeout(): Error {
  const error = new Error("The operation timed out.");
  error.name = "TimeoutError";
  return error;
}

describe("snapshot timeouts during a wait", () => {
  test("retries a timed-out snapshot and still reports CI", async () => {
    let calls = 0;
    const deps = dependencies(async () => {
      calls += 1;
      if (calls === 1) throw snapshotTimeout();
      return ciFixture();
    });
    const result = await waitForCi(
      { head: CI_HEAD, until: "first-failure", pollMs: 1 },
      deps,
    );
    expect(result.verdict.outcome).toBe("ready");
    expect(calls).toBeGreaterThan(1);
  });

  test("retries one dropped connection", async () => {
    let calls = 0;
    const deps = dependencies(async () => {
      calls += 1;
      if (calls === 1) {
        throw new TypeError(
          "Unable to connect. Is the computer able to access the url?",
        );
      }
      return ciFixture();
    });
    const result = await waitForCi(
      { head: CI_HEAD, until: "first-failure", pollMs: 1 },
      deps,
    );
    expect(result.verdict.outcome).toBe("ready");
  });

  test("does not retry after the caller aborts", async () => {
    const controller = new AbortController();
    let calls = 0;
    const deps = dependencies(async () => {
      calls += 1;
      controller.abort();
      throw snapshotTimeout();
    });
    await expect(
      waitForCi(
        { head: CI_HEAD, until: "first-failure", signal: controller.signal },
        deps,
      ),
    ).rejects.toThrow(/timed out|aborted/iu);
    expect(calls).toBe(1);
  });

  test("classifies transient Woodpecker/GitHub 5xx/429 and socket errors without masking contract or abort errors", () => {
    expect(
      isRetriableSnapshotError(new Error("snapshot schema mismatch")),
    ).toBe(false);
    expect(
      isRetriableSnapshotError(
        new Error("Woodpecker event connection timed out"),
      ),
    ).toBe(false);
    const abortError = new Error("The operation was aborted.");
    abortError.name = "AbortError";
    expect(isRetriableSnapshotError(abortError)).toBe(false);
    expect(isRetriableSnapshotError(snapshotTimeout())).toBe(true);

    for (const status of [500, 502, 503, 504, 429]) {
      expect(
        isRetriableSnapshotError(
          new WoodpeckerHttpError(status, "/api/repos/1/pipelines"),
        ),
      ).toBe(true);
    }
    for (const status of [400, 401, 403, 404]) {
      expect(
        isRetriableSnapshotError(
          new WoodpeckerHttpError(status, "/api/repos/1/pipelines"),
        ),
      ).toBe(false);
    }

    expect(
      isRetriableSnapshotError(
        new Error("GitHub request failed (502): /repos/o/r/pulls/1"),
      ),
    ).toBe(true);
    expect(
      isRetriableSnapshotError(new Error("GitHub GraphQL failed (503)")),
    ).toBe(true);
    expect(
      isRetriableSnapshotError(
        new Error("GitHub request failed (404): /repos/o/r/pulls/1"),
      ),
    ).toBe(false);

    for (const message of [
      "read ECONNRESET",
      "connect ETIMEDOUT",
      "getaddrinfo ENOTFOUND api.github.com",
      "getaddrinfo EAI_AGAIN api.github.com",
      "connect EHOSTUNREACH",
      "The socket connection was closed unexpectedly",
      "connection reset by peer",
    ]) {
      expect(isRetriableSnapshotError(new Error(message))).toBe(true);
    }
  });
});

describe("transient upstream errors during a wait", () => {
  test("retries Woodpecker 502 gateway errors, notifies transientError, and resets consecutive count on recovery", async () => {
    let calls = 0;
    const transientError = vi.fn();
    const deps = dependencies(async () => {
      calls += 1;
      if (calls <= 15) {
        throw new WoodpeckerHttpError(502, "/api/repos/1/pipelines");
      }
      if (calls === 16) {
        return pendingCi();
      }
      if (calls <= 31) {
        throw new WoodpeckerHttpError(503, "/api/repos/1/pipelines");
      }
      return ciFixture();
    });
    deps.transientError = transientError;
    const result = await waitForCi(
      { head: CI_HEAD, until: "first-failure", pollMs: 1 },
      deps,
    );
    expect(result.verdict.outcome).toBe("ready");
    expect(transientError).toHaveBeenCalledTimes(30);
    // Attempt counter resets to 1 after the successful pending snapshot at call 16.
    expect(transientError.mock.calls[0]?.[1]).toBe(1);
    expect(transientError.mock.calls[14]?.[1]).toBe(15);
    expect(transientError.mock.calls[15]?.[1]).toBe(1);
    expect(transientError.mock.calls[29]?.[1]).toBe(15);
  });

  test("fails after 20 consecutive retriable snapshot errors", async () => {
    let calls = 0;
    const transientError = vi.fn();
    const deps = dependencies(async () => {
      calls += 1;
      throw new WoodpeckerHttpError(502, "/api/repos/1/pipelines");
    });
    deps.transientError = transientError;
    await expect(
      waitForCi({ head: CI_HEAD, until: "first-failure", pollMs: 1 }, deps),
    ).rejects.toThrow("Woodpecker request failed (502)");
    expect(calls).toBe(20);
    expect(transientError).toHaveBeenCalledTimes(19);
  });
  test("a ready PR keeps waiting through a red main when main is required", async () => {
    let calls = 0;
    const deps = dependencies(async () => {
      calls++;
      const snapshot = ciFixture();
      if (calls <= 2) snapshot.main.state = "red";
      return snapshot;
    });
    const result = await waitForCi(
      {
        head: CI_HEAD,
        until: "first-failure",
        mainPolicy: "require",
        pollMs: 1,
      },
      deps,
    );
    expect(result.verdict.outcome).toBe("ready");
    expect(result.snapshot?.main.state).toBe("pending");
    expect(calls).toBe(4);
  });

  test("the default policy reports a red main only after the PR is ready", async () => {
    let calls = 0;
    const deps = dependencies(async () => {
      calls++;
      const snapshot = calls === 1 ? pendingCi() : ciFixture();
      snapshot.main.state = "red";
      return snapshot;
    });
    const result = await waitForCi(
      { head: CI_HEAD, until: "first-failure", pollMs: 1 },
      deps,
    );
    expect(result.verdict.outcome).toBe("main_red");
    // Pending, then a ready-but-red candidate confirmed on a forced read.
    expect(calls).toBe(3);
  });

  test("the generic loop accepts any snapshot and verdict", async () => {
    let calls = 0;
    const result = await waitFor<number>(
      { pollMs: 1 },
      {
        snapshot: async () => ++calls,
        evaluate: async (count) => ({
          snapshot: count,
          verdict: {
            outcome: count < 3 ? "waiting" : "failure",
            reasons: [],
            commands: [],
          },
        }),
        heartbeat: vi.fn(),
        subscribe: (signal, _wake, connected) =>
          subscription(signal, connected),
      },
    );
    expect(result.verdict.outcome).toBe("failure");
    expect(result.snapshot).toBe(3);
  });
});

function createScriptedWait(
  step: (call: number) => ReturnType<typeof pendingCi>,
) {
  let calls = 0;
  const transientError = vi.fn();
  const deps = dependencies(async () => {
    calls += 1;
    return step(calls);
  });
  deps.transientError = transientError;
  return {
    run: () =>
      waitForCi({ head: CI_HEAD, until: "first-failure", pollMs: 1 }, deps),
    getCalls: () => calls,
    attempts: () =>
      transientError.mock.calls.map(([, attempt]: unknown[]) => attempt),
    transientError,
  };
}

describe("transient post-success Woodpecker 401 errors during a wait", () => {
  test("fails immediately on initial Woodpecker 401 without retrying", async () => {
    const wait = createScriptedWait(() => {
      throw new WoodpeckerHttpError(401, "/api/repos/1/pipelines");
    });
    await expect(wait.run()).rejects.toThrow("Woodpecker request failed (401)");
    expect(wait.getCalls()).toBe(1);
    expect(wait.transientError).not.toHaveBeenCalled();
  });

  test("retries transient post-success Woodpecker 401 errors and succeeds on recovery", async () => {
    const wait = createScriptedWait((call) => {
      if (call === 1) return pendingCi();
      if (call <= 4) {
        throw new WoodpeckerHttpError(401, "/api/repos/1/pipelines");
      }
      return ciFixture();
    });
    const result = await wait.run();
    expect(result.verdict.outcome).toBe("ready");
    expect(wait.attempts()).toEqual([1, 2, 3]);
    expect(wait.transientError.mock.calls[0]?.[0]).toBeInstanceOf(
      WoodpeckerHttpError,
    );
  });

  test("fails after 3 consecutive post-success Woodpecker 401 retries", async () => {
    const wait = createScriptedWait((call) => {
      if (call === 1) return pendingCi();
      throw new WoodpeckerHttpError(401, "/api/repos/1/pipelines");
    });
    await expect(wait.run()).rejects.toThrow("Woodpecker request failed (401)");
    expect(wait.getCalls()).toBe(5);
    expect(wait.attempts()).toEqual([1, 2, 3]);
  });

  test("resets post-success Woodpecker 401 retry counter after recovery", async () => {
    const wait = createScriptedWait((call) => {
      if (call === 1 || call === 5) return pendingCi();
      if ((call >= 2 && call <= 4) || (call >= 6 && call <= 8)) {
        throw new WoodpeckerHttpError(401, "/api/repos/1/pipelines");
      }
      return ciFixture();
    });
    const result = await wait.run();
    expect(result.verdict.outcome).toBe("ready");
    expect(wait.attempts()).toEqual([1, 2, 3, 1, 2, 3]);
  });

  test("fails immediately on post-success Woodpecker 403 without retrying", async () => {
    const wait = createScriptedWait((call) => {
      if (call === 1) return pendingCi();
      throw new WoodpeckerHttpError(403, "/api/repos/1/pipelines");
    });
    await expect(wait.run()).rejects.toThrow("Woodpecker request failed (403)");
    expect(wait.getCalls()).toBe(2);
    expect(wait.transientError).not.toHaveBeenCalled();
  });
});

describe("one-shot reads before a wait", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });
  test("a quota refusal waits for the reset and then retries", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0);
    let calls = 0;
    const onWait = vi.fn();
    const value = await readThroughQuota(
      async () => {
        calls++;
        if (calls === 1) throw exhausted(Date.now() + 20);
        return "tip";
      },
      new AbortController().signal,
      null,
      onWait,
    );
    expect(value).toBe("tip");
    expect(calls).toBe(2);
    expect(onWait).toHaveBeenCalledOnce();
  });
  test("a reset past the deadline returns null for a timeout report", async () => {
    const value = await readThroughQuota(
      () => Promise.reject(exhausted(Date.now() + 60_000)),
      new AbortController().signal,
      Date.now() + 1000,
    );
    expect(value).toBeNull();
  });
  test("other errors still fail loudly", async () => {
    await expect(
      readThroughQuota(
        () => Promise.reject(new Error("contract")),
        new AbortController().signal,
        null,
      ),
    ).rejects.toThrow("contract");
  });
  test("bounded transient errors retry in readThroughQuota and recover", async () => {
    let calls = 0;
    const transientError = vi.fn();
    const value = await readThroughQuota(
      async () => {
        calls += 1;
        if (calls < 3) {
          throw new Error("GitHub request failed (502): /repos/o/r/pulls/1");
        }
        return "recovered";
      },
      new AbortController().signal,
      null,
      { transientError },
    );
    expect(value).toBe("recovered");
    expect(calls).toBe(3);
    expect(transientError).toHaveBeenCalledTimes(2);
  });
  test("persistent transient errors in readThroughQuota fail after bounded retries", async () => {
    let calls = 0;
    await expect(
      readThroughQuota(
        async () => {
          calls += 1;
          throw new WoodpeckerHttpError(503, "/api/repos/1/pipelines");
        },
        new AbortController().signal,
        null,
      ),
    ).rejects.toThrow("503");
    expect(calls).toBe(4);
  });
});
