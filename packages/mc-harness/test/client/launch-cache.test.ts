import path from "node:path";
import { expect, it } from "vitest";
import { gradleLaunchArgs } from "#daemon/client-launch.ts";

function cacheFor(namespace: string, name: string, run: string) {
  const args = gradleLaunchArgs({
    repoRoot: "/worktree",
    bootstrapPath: path.join("/tmp", run, "bootstrap.json"),
    bootstrap: {
      socket: path.join("/tmp", run, "client.sock"),
      artifacts: path.join("/state", namespace, "clients", run),
      server: "127.0.0.1:25565",
    },
    gameDir: path.join("/tmp", run, "game"),
    username: name,
    logPath: path.join("/state", namespace, "clients", run, "client.log"),
  });
  return args[args.indexOf("--project-cache-dir") + 1];
}

it("reuses the cache across restarts while isolating clients and daemon instances", () => {
  const first = cacheFor("first", "Alice", "run-1");
  expect(first).toContain(
    path.join(
      "/worktree",
      "packages/the-storm/client",
      ".gradle",
      "harness-client",
    ),
  );
  expect(cacheFor("first", "Alice", "run-2")).toBe(first);
  expect(cacheFor("first", "Bob", "run-2")).not.toBe(first);
  expect(cacheFor("second", "Alice", "run-2")).not.toBe(first);
});
