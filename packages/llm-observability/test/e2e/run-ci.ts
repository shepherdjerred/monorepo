import { mkdir } from "node:fs/promises";
import path from "node:path";
import {
  createArchiveBucket,
  e2eEnvironment,
  waitForTempo,
} from "./run-core.ts";

/** Woodpecker services: separate pods, reached by their service names. */
const HOSTS = { tempo: "tempo", minio: "minio" } as const;
const MINIO_ENDPOINT = `http://${HOSTS.minio}:9000`;

async function main(): Promise<void> {
  await waitForTempo(async () => {
    const response = await fetch(`http://${HOSTS.tempo}:3200/ready`).catch(
      () => null,
    );
    return response?.ok === true;
  });
  await createArchiveBucket(MINIO_ENDPOINT);

  const junitPath = Bun.env["CI_JUNIT_REPORT_PATH"]?.trim();
  const junitArgs: string[] = [];
  if (junitPath !== undefined && junitPath.length > 0) {
    await mkdir(path.dirname(junitPath), { recursive: true });
    junitArgs.push(
      "--reporter=default",
      "--reporter=junit",
      `--outputFile=${junitPath}`,
    );
  }

  const child = Bun.spawn(
    [
      "bun",
      "--no-install",
      "--bun",
      "vitest",
      "--config",
      "../../vitest.config.ts",
      "run",
      "test/e2e",
      ...junitArgs,
    ],
    {
      env: { ...Bun.env, ...e2eEnvironment(HOSTS) },
      stdin: "inherit",
      stdout: "inherit",
      stderr: "inherit",
      windowsHide: true,
    },
  );
  const exitCode = await child.exited;
  if (exitCode !== 0)
    throw new Error(`E2E tests exited ${exitCode.toString()}`);
}

if (import.meta.main) void main();
