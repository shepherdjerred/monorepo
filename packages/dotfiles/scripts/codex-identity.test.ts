import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, onTestFinished, test } from "vitest";
import { recordIdentity } from "../bin/codex_theme_restart_identity.ts";

const thread = "01953e61-bfb0-7d09-9df2-03136255040c";
const session = {
  hook_event_name: "SessionStart",
  session_id: thread,
  transcript_path: null,
};
const prompt = {
  ...session,
  hook_event_name: "UserPromptSubmit",
  transcript_path: "/sessions/rollout.jsonl",
};

async function fixture() {
  const directory = await mkdtemp(path.join(tmpdir(), "codex-identity-"));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  const input = {
    directory,
    terminal: "t7",
    pid: 210,
    start: "Mon Dec 14 18:08:22 2026",
    snapshot: { address: "t7", created_ms: 12_345, foreground: { pid: 210 } },
  };
  const read = async (): Promise<unknown> =>
    Bun.file(path.join(directory, "t7.json")).json();
  return { input, read };
}

test("records the foreground conversation and its first saved transcript for Toolkit", async () => {
  const { input, read } = await fixture();
  await recordIdentity({ ...input, event: prompt });
  expect(await readdir(input.directory)).toEqual([]);
  await recordIdentity({ ...input, event: session });
  const binding = { pid: 210, created: 12_345, start: input.start, thread };
  expect(await read()).toEqual({ ...binding, transcript: null });
  await recordIdentity({ ...input, event: prompt });
  expect(await read()).toEqual({
    ...binding,
    transcript: prompt.transcript_path,
  });
  expect(await readdir(input.directory)).toEqual(["t7.json"]);
});

test("rejects a stale prompt after a thread switch or process reuse", async () => {
  const { input, read } = await fixture();
  await recordIdentity({ ...input, event: session });
  const original = await read();
  await recordIdentity({ ...input, start: "changed", event: prompt });
  await recordIdentity({
    ...input,
    snapshot: { ...input.snapshot, created_ms: 54_321 },
    event: prompt,
  });
  expect(await read()).toEqual(original);
  const next = {
    ...session,
    session_id: "01953e61-bfb0-7d09-9df2-03136255040d",
  };
  await recordIdentity({ ...input, event: next });
  await recordIdentity({ ...input, event: prompt });
  expect(await read()).toMatchObject({
    thread: next.session_id,
    transcript: null,
  });
});

test("never binds a background process or another terminal", async () => {
  const { input } = await fixture();
  await recordIdentity({ ...input, pid: 211, event: session });
  await recordIdentity({ ...input, terminal: "t8", event: session });
  await expect(
    recordIdentity({ ...input, terminal: "remote/t7", event: session }),
  ).rejects.toThrow("Invalid local Herdr terminal address");
  await expect(
    recordIdentity({ ...input, event: { ...session, session_id: "invalid" } }),
  ).rejects.toThrow("Unrecognized Codex session hook payload");
  expect(await readdir(input.directory)).toEqual([]);
});
