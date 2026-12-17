import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import {
  RAM_WORKSPACE_ENOSPC_SCRIPT,
  RAM_WORKSPACE_ENOSPC_TRAP,
  wrapCommands,
} from "#src/pipeline/emit.ts";
import { LIGHT_TIER } from "#src/pipeline/tiers.ts";
import { TEST_IMAGES } from "#test-identity";

/** The checkout a step's Woodpecker script starts in: the repository root. */
const CHECKOUT = path.resolve(import.meta.dirname, "../../../..");
const OUT_OF_SPACE =
  "zfspv-pool-ram/pvc-1 12582912 12582400 512 100% /woodpecker";
const MESSAGE = "RAM workspace out of space: 0 MiB left on zfspv-pool-ram";

const directories: string[] = [];
afterEach(async () => {
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true });
});

async function scratch() {
  const dir = await mkdtemp(path.join(tmpdir(), "ram-workspace-trap-"));
  directories.push(dir);
  return dir;
}

/**
 * Runs a container's emitted commands the way Woodpecker does: one `sh -e`
 * script, from the checkout, with a `df` that reports the given workspace.
 */
async function runContainer(
  commands: readonly string[],
  options: { row?: string; retries?: number; checkout?: string } = {},
) {
  const bin = await scratch();
  await Bun.write(
    path.join(bin, "df"),
    `#!/bin/sh\necho 'Filesystem 1024-blocks Used Available Capacity Mounted on'\necho '${options.row ?? OUT_OF_SPACE}'\n`,
  );
  await Bun.spawn(["chmod", "+x", path.join(bin, "df")], {
    windowsHide: true,
  }).exited;
  const script = [
    RAM_WORKSPACE_ENOSPC_TRAP,
    ...wrapCommands({
      key: "verify",
      label: "verify",
      image: TEST_IMAGES.base,
      commands,
      timeoutMinutes: 1,
      resources: LIGHT_TIER,
      ...(options.retries === undefined ? {} : { retries: options.retries }),
    }),
  ].join("\n");
  const child = Bun.spawn(["sh", "-e", "-c", script], {
    cwd: options.checkout ?? CHECKOUT,
    env: {
      ...Bun.env,
      CI_PIPELINE_NUMBER: "1",
      PATH: `${bin}:${Bun.env["PATH"] ?? ""}`,
    },
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });
  const stdout = new Response(child.stdout).text();
  const stderr = new Response(child.stderr).text();
  return {
    exitCode: await child.exited,
    stdout: await stdout,
    stderr: await stderr,
  };
}

describe("RAM workspace ENOSPC trap", () => {
  test("names the RAM pool on an out-of-space failure and keeps the step's exit status", async () => {
    const script = Bun.file(path.join(CHECKOUT, RAM_WORKSPACE_ENOSPC_SCRIPT));
    expect(await script.exists()).toBe(true);
    const { exitCode, stderr } = await runContainer([
      "echo building",
      "exit 7",
    ]);
    expect(exitCode).toBe(7);
    expect(stderr).toContain(MESSAGE);
    expect(stderr).toContain("CIRamPoolSpaceLow");
  });

  test("keeps a retried step's final status", async () => {
    const { exitCode, stderr } = await runContainer(["exit 3"], {
      retries: 2,
    });
    expect(exitCode).toBe(1);
    expect(stderr).toContain("attempt 2 of 2 failed");
    expect(stderr).toContain(MESSAGE);
  });

  test.each([
    ["a successful step", ["true"], OUT_OF_SPACE, 0],
    [
      "a failure with space left",
      ["exit 2"],
      "zfspv-pool-ram/pvc-1 12582912 1048576 11534336 9% /woodpecker",
      2,
    ],
    [
      "a failure on an NVMe workspace",
      ["exit 2"],
      "zfspv-pool-nvme/pvc-1 33554432 33554432 0 100% /woodpecker",
      2,
    ],
  ] as const)(
    "adds nothing to %s and keeps its status",
    async (_case, commands, row, status) => {
      const { exitCode, stderr } = await runContainer(commands, { row });
      expect(exitCode).toBe(status);
      expect(stderr).not.toContain("RAM workspace");
    },
  );

  test("fails as before in a checkout older than the script", async () => {
    const { exitCode, stderr } = await runContainer(["exit 5"], {
      checkout: await scratch(),
    });
    expect(exitCode).toBe(5);
    expect(stderr).toBe("");
  });

  test("keeps the step's status when the explanation itself fails", async () => {
    const checkout = await scratch();
    await mkdir(path.join(checkout, "ci/scripts"), { recursive: true });
    await Bun.write(
      path.join(checkout, RAM_WORKSPACE_ENOSPC_SCRIPT),
      "echo explanation broke >&2\nexit 9\n",
    );
    for (const [commands, status] of [
      [["exit 5"], 5],
      [["true"], 0],
    ] as const) {
      const { exitCode } = await runContainer(commands, { checkout });
      expect(exitCode).toBe(status);
    }
  });
});
