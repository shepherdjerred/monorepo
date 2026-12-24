import { mkdir, mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, expect, test } from "vitest";
import { stopAgentProcesses } from "./agent-processes.ts";

const CHECKOUT = "/tmp/temporal-remediation-link-rot-a1/monorepo";
const OTHER = "/tmp/temporal-remediation-link-rot-b2/monorepo";
let procDir: string;

beforeEach(async () => {
  procDir = await mkdtemp(`${tmpdir()}/agent-processes-`);
  await Bun.write(`${procDir}/meminfo`, "");
});
afterEach(async () => {
  await rm(procDir, { recursive: true, force: true });
});

async function addProcess(
  pid: number,
  { mounted, cwd }: { mounted: string; cwd: string },
): Promise<void> {
  await mkdir(`${procDir}/${String(pid)}`);
  await Bun.write(
    `${procDir}/${String(pid)}/mountinfo`,
    `36 35 98:0 / / rw - ext4 /dev/root rw\n37 36 98:0 /x ${mounted} rw - ext4 /dev/root rw\n`,
  );
  await symlink(cwd, `${procDir}/${String(pid)}/cwd`);
}

function endedBy(killed: number[]) {
  return (pid: number): void => {
    killed.push(pid);
    // The next scan no longer finds it.
    Bun.spawnSync(["rm", "-r", `${procDir}/${String(pid)}`], {
      windowsHide: true,
    });
  };
}

test("ends the processes of this checkout and no others", async () => {
  await addProcess(101, { mounted: CHECKOUT, cwd: "/" });
  await addProcess(102, { mounted: "/run", cwd: `${CHECKOUT}/docs` });
  await addProcess(103, { mounted: OTHER, cwd: OTHER });
  await addProcess(104, { mounted: "/run", cwd: `${CHECKOUT}-other` });
  await mkdir(`${procDir}/105`);
  const killed: number[] = [];
  await stopAgentProcesses(CHECKOUT, procDir, endedBy(killed));
  expect(new Set(killed)).toEqual(new Set([101, 102]));
});

test("fails when a process cannot be ended", async () => {
  await addProcess(101, { mounted: CHECKOUT, cwd: "/" });
  await expect(
    stopAgentProcesses(CHECKOUT, procDir, () => {
      throw Object.assign(new Error("not permitted"), { code: "EPERM" });
    }),
  ).rejects.toThrow("not permitted");
});
