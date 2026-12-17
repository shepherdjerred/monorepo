import { expect, test } from "vitest";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mediaTestDatabaseUrl } from "#testing/postgres.ts";
import { workerFilePath } from "#automation/files/paths/locations.ts";
import {
  assertHistoricalTransitionUnchanged,
  observedCompensationHarness,
} from "./fixtures/test-harness.ts";

const { current } = observedCompensationHarness();

test.each([
  "publication-effect-ack:rollback_rejected_link",
  "native-compensation-before-commit",
])(
  "actual SIGKILL at %s cold-reconciles exact durable identities without changing the interrupted publication",
  async (phase) => {
    const { f, input, db } = current();
    const databaseUrl = await mediaTestDatabaseUrl(db);
    const config = path.join(f.file.directory, "compensation-crash.json");
    await writeFile(
      config,
      JSON.stringify({
        databaseUrl,
        roots: f.context.files.roots,
        workerPodUid: f.context.workerPodUid,
        input,
        phase,
      }),
    );
    const child = spawn(
      process.execPath,
      [fileURLToPath(new URL("fixtures/crash.ts", import.meta.url)), config],
      { stdio: ["ignore", "ignore", "pipe"], windowsHide: true },
    );
    let diagnostics = "";
    child.stderr.on("data", (chunk: Buffer) => {
      diagnostics += chunk.toString();
    });
    try {
      const [, signal] = await once(child, "exit");
      expect(signal, diagnostics).toBe("SIGKILL");
    } finally {
      if (child.exitCode === null && child.signalCode === null)
        child.kill("SIGKILL");
    }
    const interrupted =
      await db.nativePublicationCompensationContinuation.findUniqueOrThrow({
        where: { id: input.continuationId },
      });
    expect(interrupted.executionEvidence).not.toBeNull();
    expect(interrupted.completion).toBeNull();
    await f.observe(input);
    expect(await f.activities.compensateNativePublicationFiles(input)).toEqual({
      status: "compensated",
      reason: null,
    });
    const completed =
      await db.nativePublicationCompensationContinuation.findUniqueOrThrow({
        where: { id: input.continuationId },
      });
    expect(completed.executionEvidence).toEqual(interrupted.executionEvidence);
    expect(completed.completion).not.toBeNull();
    await assertHistoricalTransitionUnchanged(db, f);
    expect(
      await readFile(workerFilePath(f.file.context, f.canonicalPath), "utf8"),
    ).toBe(f.published.content);
    expect(await f.activities.compensateNativePublicationFiles(input)).toEqual({
      status: "compensated",
      reason: null,
    });
    expect(
      await db.nativePublicationCompensationContinuation.findUniqueOrThrow({
        where: { id: input.continuationId },
      }),
    ).toEqual(completed);
  },
);
