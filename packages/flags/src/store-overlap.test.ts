import { Database } from "bun:sqlite";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import type { FlagValue } from "@shepherdjerred/feature-flags/evaluate.ts";
import { migrations, userVersion } from "./migrations.ts";
import { FlagStore } from "./store.ts";

// A rolling release runs the outgoing and incoming pods on one SQLite file
// for a few seconds. These tests open the file the way the second pod does.

const SEED = { kind: "system", id: "seed" } as const;
const OPERATOR = { kind: "human", id: "operator@example.com" } as const;
const DEPLOYMENT = "overlap/prod";

const flag = (enabled: boolean): FlagValue => ({
  type: "boolean",
  key: "dares_enabled",
  default: enabled,
  rollouts: [],
});

let dir: string;
let dbPath: string;

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "flags-overlap-"));
  dbPath = path.join(dir, "flags.sqlite");
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** Runs SQL in another process, as the other pod's connection does. */
function otherProcess(script: string) {
  return Bun.spawn([process.execPath, "-e", script], {
    stdout: "pipe",
    stderr: "inherit",
    windowsHide: true,
  });
}

async function firstLine(stream: ReadableStream<Uint8Array>): Promise<string> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let text = "";
  while (!text.includes("\n")) {
    const { done, value } = await reader.read();
    if (done) break;
    text += decoder.decode(value);
  }
  reader.releaseLock();
  return text.trim();
}

test("a second process opens a migrated file without re-running a step", () => {
  const outgoing = FlagStore.open(dbPath);
  const incoming = FlagStore.open(dbPath);
  try {
    const db = new Database(dbPath, { readonly: true });
    try {
      expect(userVersion(db)).toBe(migrations.length);
      expect(
        db
          .query<{ count: number }, []>(
            "SELECT COUNT(*) AS count FROM store_meta WHERE name = 'audit_started_at'",
          )
          .get()?.count,
      ).toBe(1);
    } finally {
      db.close();
    }
  } finally {
    incoming.close();
    outgoing.close();
  }
});

test("a write by one process is what the other process evaluates next", () => {
  const outgoing = FlagStore.open(dbPath);
  const incoming = FlagStore.open(dbPath);
  try {
    outgoing.seedDocuments([{ id: DEPLOYMENT, flags: [flag(false)] }], SEED);
    expect(incoming.evaluate(DEPLOYMENT, "dares_enabled", {})).toEqual({
      kind: "value",
      value: false,
    });

    expect(incoming.apply(DEPLOYMENT, 1, [flag(true)], OPERATOR)).toEqual({
      ok: true,
      revision: 2,
    });
    // The outgoing process cached revision 1; the stored revision replaces it.
    expect(outgoing.evaluate(DEPLOYMENT, "dares_enabled", {})).toEqual({
      kind: "value",
      value: true,
    });

    // A write gated on the revision the other process replaced is a conflict.
    const stale = outgoing.apply(DEPLOYMENT, 1, [flag(false)], OPERATOR);
    expect(stale).toMatchObject({
      ok: false,
      failure: { kind: "conflict", document: { revision: 2 } },
    });
  } finally {
    incoming.close();
    outgoing.close();
  }
});

test("a write waits for the other process's write lock, then gates on what it committed", async () => {
  const store = FlagStore.open(dbPath);
  try {
    store.seedDocuments([{ id: DEPLOYMENT, flags: [flag(false)] }], SEED);
    // The other process takes the write lock, bumps the revision, and holds
    // the lock for a moment before it commits.
    const other = otherProcess(`
      import { Database } from "bun:sqlite";
      const db = new Database(${JSON.stringify(dbPath)});
      db.run("BEGIN IMMEDIATE");
      db.run("UPDATE deployment SET revision = revision + 1 WHERE id = '${DEPLOYMENT}'");
      console.log("locked");
      await Bun.sleep(300);
      db.run("COMMIT");
      db.close();
    `);
    expect(await firstLine(other.stdout)).toBe("locked");

    const started = performance.now();
    const result = store.apply(DEPLOYMENT, 1, [flag(true)], OPERATOR);
    const waited = performance.now() - started;

    expect(await other.exited).toBe(0);
    expect(waited).toBeGreaterThan(100);
    expect(result).toMatchObject({
      ok: false,
      failure: { kind: "conflict", document: { revision: 2 } },
    });
    expect(store.apply(DEPLOYMENT, 2, [flag(true)], OPERATOR)).toEqual({
      ok: true,
      revision: 3,
    });
  } finally {
    store.close();
  }
});
