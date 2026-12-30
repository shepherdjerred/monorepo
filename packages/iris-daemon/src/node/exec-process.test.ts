import os from "node:os";
import { describe, expect, test } from "vitest";
import { runManagedProcess } from "#src/node/exec-process.ts";

describe("runManagedProcess timeout and cancellation", () => {
  test("returns promptly on timeout even when grandchild holds stdout open", async () => {
    const started = Date.now();
    const res = await runManagedProcess({
      argv: ["/bin/sh", "-c", "echo before; (sleep 30) & sleep 30"],
      cwd: os.tmpdir(),
      env: { PATH: "/usr/bin:/bin" },
      timeoutMs: 350,
    });
    const elapsed = Date.now() - started;

    expect(res.timedOut).toBe(true);
    expect(res.exitCode).toBe(124);
    expect(res.stdout).toContain("before");
    expect(res.stderr).toContain("timed out");
    expect(elapsed).toBeLessThan(2000);
  });

  test("returns promptly on AbortSignal even when grandchild holds stdout open", async () => {
    const controller = new AbortController();
    setTimeout(() => {
      controller.abort("user_stop");
    }, 200);

    const started = Date.now();
    const res = await runManagedProcess({
      argv: ["/bin/sh", "-c", "(sleep 30) & sleep 30"],
      cwd: os.tmpdir(),
      env: { PATH: "/usr/bin:/bin" },
      timeoutMs: 10_000,
      signal: controller.signal,
    });
    const elapsed = Date.now() - started;

    expect(res.timedOut).toBe(false);
    expect(res.stderr).toContain("aborted");
    expect(elapsed).toBeLessThan(2000);
  });
});
