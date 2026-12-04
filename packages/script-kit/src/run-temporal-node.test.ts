import { chmod, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import {
  resolveVerifiedNode,
  spawnManagedProcessGroup,
} from "./run-temporal-node.ts";

describe("resolveVerifiedNode", () => {
  test("rejects an empty or relative override", async () => {
    for (const executable of ["", "node"]) {
      await expect(
        resolveVerifiedNode(import.meta.dir, executable),
      ).rejects.toThrow(
        "CI_PREINSTALLED_NODE must be an absolute executable path.",
      );
    }
  });

  test("requires the executable to report the checkout's exact Node version", async () => {
    if (process.platform === "win32") return;
    const directory = await mkdtemp(path.join(tmpdir(), "verified-node-"));
    try {
      const executable = path.join(directory, "node");
      const config = path.join(directory, ".mise.toml");
      await Bun.write(config, '[tools]\nnode = "24.22.3"\n');
      await Bun.write(executable, "#!/bin/sh\necho v24.22.3\n");
      await chmod(executable, 0o644);
      await expect(resolveVerifiedNode(directory, executable)).rejects.toThrow(
        "CI_PREINSTALLED_NODE must point to an executable file.",
      );

      await chmod(executable, 0o755);
      await expect(resolveVerifiedNode(directory, executable)).resolves.toBe(
        executable,
      );

      await Bun.write(config, '[tools]\nnode = "24.22.4"\n');
      await expect(resolveVerifiedNode(directory, executable)).rejects.toThrow(
        "CI_PREINSTALLED_NODE version must match Node 24.22.4 from .mise.toml.",
      );
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

describe("spawnManagedProcessGroup", () => {
  let directory = "";

  afterEach(async () => {
    if (directory !== "") {
      await rm(directory, { recursive: true, force: true });
      directory = "";
    }
  });

  test("reaps orphaned grandchildren sharing the runner process group when worker exits abruptly", async () => {
    if (process.platform === "win32") return;
    directory = await mkdtemp(path.join(tmpdir(), "managed-pgid-reap-"));
    const pidFile = path.join(directory, "grandchild.pid");
    const workerScript = path.join(directory, "worker.ts");
    await Bun.write(
      workerScript,
      [
        'import { spawn } from "node:child_process";',
        `const pidFile = ${JSON.stringify(pidFile)};`,
        'const server = spawn("/bin/sh", ["-c", "exec -a temporal-test-server /bin/sleep 60"], { stdio: "ignore" });',
        "await Bun.sleep(50);",
        "await Bun.write(pidFile, String(server.pid));",
        "process.exit(2);",
      ].join("\n"),
    );

    const exitCode = await spawnManagedProcessGroup(
      [process.execPath, workerScript],
      {
        cwd: directory,
        env: Bun.env,
      },
    );
    expect(exitCode).toBe(2);

    const rawPid = await Bun.file(pidFile).text();
    const grandchildPid = Number(rawPid.trim());
    expect(Number.isInteger(grandchildPid)).toBe(true);
    expect(grandchildPid).toBeGreaterThan(0);

    const deadline = Date.now() + 1000;
    while (isPidAlive(grandchildPid) && Date.now() < deadline) {
      await Bun.sleep(20);
    }
    expect(isPidAlive(grandchildPid)).toBe(false);
  }, 15_000);
});
