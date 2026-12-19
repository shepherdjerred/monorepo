import { Database } from "bun:sqlite";
import { mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { readMuseUsage } from "#lib/agent/usage-muse.ts";
import { museRoot } from "#lib/agent/usage-helpers.ts";
import type { OsProcessEntry } from "#lib/tend/types.ts";
import {
  addMuseFork,
  MUSE_FORK_ID,
  MUSE_SESSION_ID,
  writeMuseFixture,
} from "./usage-fixtures.ts";

let home = "";

beforeEach(async () => {
  home = await mkdtemp(path.join(os.tmpdir(), "agent-usage-muse-"));
});

afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

describe("Muse terminal usage", () => {
  test("requires the live serve lock to belong to the terminal's process tree", async () => {
    const fixture = await writeMuseFixture(museRoot(home));
    const fork = await addMuseFork(fixture);
    const database = new Database(fixture.dbPath);
    database.run("UPDATE sessions SET msp_kind = 'root' WHERE session_id = ?", [
      MUSE_FORK_ID,
    ]);
    database.close();
    await writeFile(
      path.join(fixture.museRoot, path.dirname(fork), ".session.lock"),
      "pid=8001\nrole=serve\n",
    );
    const lock = path.join(fixture.sessionDir, ".session.lock");
    await writeFile(lock, "pid=9001\nrole=serve\n");
    const process: OsProcessEntry = {
      pid: 9001,
      ppid: 9000,
      processStart: "unused",
      command: "muse-bin-2.9.0.exe",
      args: "muse-bin-2.9.0.exe serve",
      elapsedSeconds: 10,
    };
    const input = {
      id: "t1",
      cwd: "/Users/example/project",
      home,
      provider: "muse",
      argv: ["muse"],
    };
    const processes = new Map([
      [process.pid, process],
      [8001, { ...process, pid: 8001, ppid: 8000 }],
    ]);
    expect(await readMuseUsage({ ...input, pid: 7000 }, processes)).toEqual({});
    expect(
      await readMuseUsage({ ...input, id: "t2", pid: 8000 }, processes),
    ).toMatchObject({ sessionId: MUSE_FORK_ID });
    const owned = await readMuseUsage({ ...input, pid: 9000 }, processes);
    expect(owned).toMatchObject({
      sessionId: MUSE_SESSION_ID,
      model: "muse-wonder-1.0",
      modelSource: "live",
      costKind: "api-equivalent",
    });
    expect(owned.costUsd).toBeGreaterThan(0);
    const stale = new Date(Date.now() - 60_000);
    await utimes(lock, stale, stale);
    expect(await readMuseUsage({ ...input, pid: 9000 }, processes)).toEqual({});
  });
});
