import { Database } from "bun:sqlite";
import { mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { readKimiUsage } from "#lib/agent/usage-kimi.ts";
import { readMuseUsage } from "#lib/agent/usage-muse.ts";
import { defaultHistoryPaths } from "#lib/history/paths.ts";
import type { OsProcessEntry } from "#lib/tend/types.ts";
import {
  KIMI_SESSION_ID,
  kimiMainWire,
  writeKimiFixture,
} from "#test/history/history-fixtures/kimi.ts";
import {
  addMuseFork,
  MUSE_FORK_ID,
  MUSE_SESSION_ID,
  writeMuseFixture,
} from "#test/history/history-fixtures/muse.ts";

let home = "";

beforeEach(async () => {
  home = await mkdtemp(path.join(os.tmpdir(), "agent-usage-kimi-muse-"));
});

afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

describe("Kimi terminal usage", () => {
  test("reads effort and per-turn cost only from the exact session's main wire", async () => {
    await writeKimiFixture(defaultHistoryPaths(home).kimiSessionsDir, [
      ...kimiMainWire(),
      { type: "config.update", agentId: "main", thinkingEffort: "high" },
      {
        type: "llm.request",
        kind: "compaction",
        agentId: "main",
        thinkingEffort: "low",
      },
    ]);
    const input = { id: "t1", home, provider: "kimi", argv: ["kimi"] };
    expect(await readKimiUsage(input)).toEqual({});
    expect(await readKimiUsage({ ...input, sessionId: "../escape" })).toEqual(
      {},
    );
    const usage = await readKimiUsage({ ...input, sessionId: KIMI_SESSION_ID });
    expect(usage).toMatchObject({
      effort: "high",
      effortSource: "live",
      costKind: "api-equivalent",
      costScope: "session",
    });
    expect(usage.costUsd).toBeGreaterThan(0);
    expect(usage.costUsd).toBeLessThan(0.1);
  });
});

describe("Muse terminal usage", () => {
  test("requires the live serve lock to belong to the terminal's process tree", async () => {
    const fixture = await writeMuseFixture(defaultHistoryPaths(home).museRoot);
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
