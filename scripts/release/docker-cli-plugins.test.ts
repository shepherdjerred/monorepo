import { afterEach, describe, expect, test } from "vitest";
import { mkdir, mkdtemp, readlink, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  callerCliPluginsDir,
  linkCallerCliPlugins,
} from "./docker-cli-plugins.ts";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(
    roots.splice(0).map(async (root) => rm(root, { recursive: true })),
  );
});

async function tempRoot(): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "docker-cli-plugins-"));
  roots.push(root);
  return root;
}

describe("callerCliPluginsDir", () => {
  test("prefers DOCKER_CONFIG, then HOME/.docker", () => {
    expect(callerCliPluginsDir({ DOCKER_CONFIG: "/cfg", HOME: "/h" })).toBe(
      "/cfg/cli-plugins",
    );
    expect(callerCliPluginsDir({ HOME: "/h" })).toBe("/h/.docker/cli-plugins");
    expect(callerCliPluginsDir({})).toBeUndefined();
  });
});

describe("linkCallerCliPlugins", () => {
  test("links the caller's plugin directory into the isolated config", async () => {
    const root = await tempRoot();
    const plugins = path.join(root, "home", ".docker", "cli-plugins");
    const isolated = path.join(root, "isolated");
    await mkdir(plugins, { recursive: true });
    await mkdir(isolated);
    await linkCallerCliPlugins({ HOME: path.join(root, "home") }, isolated);
    expect(await readlink(path.join(isolated, "cli-plugins"))).toBe(plugins);
  });

  test("does nothing when the caller has no plugin directory", async () => {
    const root = await tempRoot();
    const isolated = path.join(root, "isolated");
    await mkdir(isolated);
    await linkCallerCliPlugins({ HOME: path.join(root, "home") }, isolated);
    expect(await Bun.file(path.join(isolated, "cli-plugins")).exists()).toBe(
      false,
    );
  });
});
