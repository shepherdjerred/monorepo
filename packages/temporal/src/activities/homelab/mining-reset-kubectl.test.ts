import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { boundedKubectl } from "./mining-reset-kubectl.ts";

let directory = "";

async function fakeKubectl(script: string): Promise<string> {
  const file = path.join(directory, "kubectl");
  await writeFile(file, `#!/bin/sh\n${script}\n`);
  await chmod(file, 0o755);
  return file;
}

beforeEach(async () => {
  directory = await mkdtemp(path.join(tmpdir(), "bounded-kubectl-"));
});

afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

test("a kubectl that never answers is killed and reported as a failure", async () => {
  const binary = await fakeKubectl("echo started; exec sleep 60");
  const result = await boundedKubectl(1000, binary)(["exec"]);
  // SIGKILL: 128 + 9.
  expect(result).toEqual({ stdout: "started\n", stderr: "", exitCode: 137 });
});

test("a kubectl that answers in time keeps its output and exit code", async () => {
  const binary = await fakeKubectl('echo "$1"; echo refused >&2; exit 3');
  expect(await boundedKubectl(10_000, binary)(["get"])).toEqual({
    stdout: "get\n",
    stderr: "refused\n",
    exitCode: 3,
  });
});
