import { mkdir, mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import type { GuardExecutor } from "#src/guard/app.ts";
import { stopOldDaemons } from "#src/guard/server.ts";

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const close of closers.splice(0)) await close();
});

/** A guard folder in which each named daemon left a real socket behind. */
async function setUp(sockets: readonly string[]) {
  // A socket path has room for about 100 characters, so $TMPDIR is too long.
  const stateDir = await mkdtemp("/tmp/iris-guard-");
  closers.push(() => rm(stateDir, { recursive: true, force: true }));
  for (const socket of sockets) {
    const unix = path.join(stateDir, ".toolkit", socket);
    await mkdir(path.dirname(unix), { recursive: true });
    const server = Bun.serve({ unix, fetch: () => new Response() });
    closers.push(() => server.stop(true));
  }
  return { stateDir, workDir: path.join(stateDir, "work") };
}

it("stops every daemon the previous release left running", async () => {
  const paths = await setUp([
    "mc/daemon.sock",
    "discord/identities/storm/daemon.sock",
    "discord/identities/me/daemon.sock",
  ]);
  const execute = vi.fn<GuardExecutor>(() => Promise.resolve({ ok: true }));
  await stopOldDaemons(paths, execute);
  expect(execute.mock.calls.map(([req]) => [req.tool, ...req.args])).toEqual([
    ["mc", "daemon", "stop"],
    ["discord", "daemon", "stop", "--as", "storm"],
    ["discord", "daemon", "stop", "--as", "me"],
  ]);
});

it("runs nothing when no daemon was left", async () => {
  const execute = vi.fn<GuardExecutor>(() => Promise.resolve({ ok: true }));
  await stopOldDaemons(await setUp([]), execute);
  expect(execute).not.toHaveBeenCalled();
});

it("reports a daemon that would not stop", async () => {
  const log = vi.spyOn(console, "error").mockReturnValue();
  await stopOldDaemons(await setUp(["mc/daemon.sock"]), () =>
    Promise.resolve({ ok: false, exitCode: 1, stderr: "still busy" }),
  );
  expect(log).toHaveBeenCalledWith(
    "Could not stop the old mc daemon: still busy",
  );
});
