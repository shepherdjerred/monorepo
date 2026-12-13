import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "vitest";
import { forumErrorEnvelope, importForumErrors } from "#src/error-import.ts";

const dsn = "http://publickey@localhost:7371/24";
const anchor = "a".repeat(64);
const row = {
  error_id: 8,
  exception_date: 1_700_000_000,
  filename: "src/addons/Storm/Forum/Service/Theme.php",
  line: 12,
  anchor,
};
const run = async (args: readonly string[]) =>
  args.includes("--latest")
    ? JSON.stringify({ latest: 7, anchor })
    : JSON.stringify({
        latest: 8,
        anchor,
        errors: args.at(-1) === "7" ? [row] : [],
      });
const success = async () => new Response(null, { status: 200 });
test("distinguishes reused IDs and timestamps when source locations differ", () => {
  const first = forumErrorEnvelope("prod", row).id;
  expect(
    forumErrorEnvelope("prod", { ...row, line: row.line + 1 }).id,
  ).not.toBe(first);
  expect(
    forumErrorEnvelope("prod", {
      ...row,
      filename: "src/addons/Storm/Forum/Other.php",
    }).id,
  ).not.toBe(first);
});
const resetRead = async (args: readonly string[]) =>
  JSON.stringify({
    latest: 8,
    anchor,
    errors: args.at(-1) === "0" ? [row] : [],
  });
function accepted(init: RequestInit): Response {
  if (typeof init.body !== "string")
    throw new TypeError("Expected envelope text");
  const match = /"event_id":"([a-f0-9]{32})"/u.exec(init.body);
  if (match?.[1] === undefined) throw new Error("Missing event ID");
  return Response.json({ id: match[1] });
}

test("initializes without backfill and retries rejected delivery with a stable id", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "forum-errors-"));
  const cursorPath = path.join(directory, "cursor.json");
  const bodies: string[] = [];
  let fail = true;
  const send = async (_url: URL, init: RequestInit) => {
    if (typeof init.body !== "string")
      throw new TypeError("Expected envelope text");
    bodies.push(init.body);
    return fail ? new Response(null, { status: 503 }) : accepted(init);
  };
  try {
    await importForumErrors({ stage: "prod", dsn, cursorPath, run, send });
    expect(bodies).toHaveLength(0);
    await expect(
      importForumErrors({ stage: "prod", dsn, cursorPath, run, send }),
    ).rejects.toThrow("HTTP 503");
    fail = false;
    await importForumErrors({ stage: "prod", dsn, cursorPath, run, send });
    expect(bodies).toHaveLength(2);
    expect(bodies[0]).toBe(bodies[1]);
    expect(await Bun.file(cursorPath).json()).toEqual({ lastId: 8, anchor });
    await importForumErrors({ stage: "prod", dsn, cursorPath, run, send });
    expect(bodies).toHaveLength(2);
    expect(bodies[1]).not.toContain("request_state");
    expect(bodies[1]).not.toContain("user_id");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("refuses filenames outside the owned addon and oversized batches", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "forum-errors-"));
  const cursorPath = path.join(directory, "cursor.json");
  try {
    await Bun.write(cursorPath, JSON.stringify({ lastId: 0, anchor: null }));
    await expect(
      importForumErrors({
        stage: "prod",
        dsn,
        cursorPath,
        send: success,
        run: async () =>
          JSON.stringify({
            latest: 8,
            anchor: null,
            errors: [{ ...row, filename: "src/addons/Other/secret.php" }],
          }),
      }),
    ).rejects.toThrow();
    await expect(
      importForumErrors({
        stage: "prod",
        dsn,
        cursorPath,
        send: success,
        run: async () =>
          JSON.stringify({
            latest: 8,
            anchor: null,
            errors: Array.from({ length: 11 }, () => row),
          }),
      }),
    ).rejects.toThrow();
    await expect(
      importForumErrors({
        stage: "prod",
        dsn,
        cursorPath,
        run: async () =>
          JSON.stringify({ latest: 8, anchor: null, errors: [row] }),
        send: async () => Response.json({ id: "wrong" }),
      }),
    ).rejects.toThrow("receipt did not match");
    expect(await Bun.file(cursorPath).json()).toEqual({
      lastId: 0,
      anchor: null,
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("drains bounded pages across repeated worker runs", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "forum-errors-"));
  const cursorPath = path.join(directory, "cursor.json");
  const rows = Array.from({ length: 11 }, (_, index) => ({
    ...row,
    error_id: index + 1,
  }));
  let delivered = 0;
  const page = async (args: readonly string[]) => {
    const cursor = Number(args.at(-1));
    return JSON.stringify({
      latest: 11,
      anchor: cursor === 0 ? null : anchor,
      errors: rows.filter((entry) => entry.error_id > cursor).slice(0, 10),
    });
  };
  const send = async (_url: URL, init: RequestInit) => {
    delivered += 1;
    return accepted(init);
  };
  try {
    await Bun.write(cursorPath, JSON.stringify({ lastId: 0, anchor: null }));
    await importForumErrors({
      stage: "prod",
      dsn,
      cursorPath,
      run: page,
      send,
    });
    expect(delivered).toBe(10);
    expect(await Bun.file(cursorPath).json()).toEqual({ lastId: 10, anchor });
    await importForumErrors({
      stage: "prod",
      dsn,
      cursorPath,
      run: page,
      send,
    });
    expect(delivered).toBe(11);
    expect(await Bun.file(cursorPath).json()).toEqual({ lastId: 11, anchor });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("recovers after XenForo truncates and restarts error IDs", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "forum-errors-"));
  const cursorPath = path.join(directory, "cursor.json");
  let delivered = 0;
  const send = async (_url: URL, init: RequestInit) => {
    delivered += 1;
    return accepted(init);
  };
  try {
    await Bun.write(cursorPath, JSON.stringify({ lastId: 50, anchor }));
    await importForumErrors({
      stage: "prod",
      dsn,
      cursorPath,
      run: resetRead,
      send,
    });
    expect(delivered).toBe(1);
    expect(await Bun.file(cursorPath).json()).toEqual({ lastId: 8, anchor });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("replays after the old ID is reused even when the new maximum exceeds it", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "forum-errors-"));
  const cursorPath = path.join(directory, "cursor.json");
  let delivered = 0;
  try {
    await Bun.write(cursorPath, JSON.stringify({ lastId: 7, anchor }));
    await importForumErrors({
      stage: "prod",
      dsn,
      cursorPath,
      run: async (args) =>
        JSON.stringify({
          latest: 100,
          anchor: args.at(-1) === "7" ? "b".repeat(64) : null,
          errors: args.at(-1) === "0" ? [row] : [],
        }),
      send: async (_url, init) => {
        delivered++;
        return accepted(init);
      },
    });
    expect(delivered).toBe(1);
    expect(await Bun.file(cursorPath).json()).toEqual({ lastId: 8, anchor });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
