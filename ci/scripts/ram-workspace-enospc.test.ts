import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";

const SCRIPT = path.join(import.meta.dirname, "ram-workspace-enospc.sh");
const GIB_KIB = 1024 * 1024;

const directories: string[] = [];
afterEach(async () => {
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true });
});

/** A `df` that prints one `df -P` row for the workspace, or never returns. */
async function fakeDf(row: string) {
  const dir = await mkdtemp(path.join(tmpdir(), "ram-workspace-enospc-"));
  directories.push(dir);
  await Bun.write(
    path.join(dir, "df"),
    row === "hang"
      ? "#!/bin/sh\nexec sleep 60\n"
      : `#!/bin/sh\necho 'Filesystem 1024-blocks Used Available Capacity Mounted on'\necho '${row}'\n`,
  );
  await Bun.spawn(["chmod", "+x", path.join(dir, "df")], {
    windowsHide: true,
  }).exited;
  return dir;
}

async function explain(args: readonly string[], row: string) {
  const dir = await fakeDf(row);
  const child = Bun.spawn(["sh", SCRIPT, ...args], {
    env: { ...Bun.env, PATH: `${dir}:${Bun.env["PATH"] ?? ""}` },
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { exitCode, stdout, stderr };
}

const ram = (availableKib: number) =>
  `zfspv-pool-ram/pvc-1 12582912 12000000 ${String(availableKib)} 99% /woodpecker`;

describe("RAM workspace ENOSPC explanation", () => {
  test("names the RAM pool and the space left when a failed step's workspace is out of space", async () => {
    const { exitCode, stdout, stderr } = await explain(
      ["1", "/woodpecker"],
      ram(512 * 1024),
    );
    expect(exitCode).toBe(0);
    expect(stdout).toBe("");
    expect(stderr).toBe(
      "RAM workspace out of space: 512 MiB left on zfspv-pool-ram (workspace quota 12Gi). The step most likely failed with ENOSPC, not a test failure; CIRamPoolSpaceLow tracks the pool.\n",
    );
    // Just under the threshold still counts; the workspace defaults to Woodpecker's.
    const edge = await explain(["137"], ram(GIB_KIB - 1));
    expect(edge.stderr).toContain("1023 MiB left on zfspv-pool-ram");
  });

  test.each([
    ["the step succeeded", "0", ram(0)],
    ["a gibibyte is still free", "2", ram(GIB_KIB)],
    [
      "the claim was routed to NVMe",
      "2",
      "zfspv-pool-nvme/pvc-1 33554432 33554432 0 100% /woodpecker",
    ],
    ["df printed nothing usable", "2", "garbage"],
  ])("says nothing and exits 0 when %s", async (_case, status, row) => {
    expect(await explain([status], row)).toEqual({
      exitCode: 0,
      stdout: "",
      stderr: "",
    });
  });

  test("never holds the step open on a wedged filesystem", async () => {
    const started = Date.now();
    const { exitCode } = await explain(["1"], "hang");
    expect(exitCode).toBe(0);
    expect(Date.now() - started).toBeLessThan(15_000);
  }, 20_000);

  test("requires the step's exit status", async () => {
    const { exitCode, stderr } = await explain([], ram(0));
    expect(exitCode).not.toBe(0);
    expect(stderr).toContain("usage: ram-workspace-enospc.sh <exit status>");
  });
});
