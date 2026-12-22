import { createHash } from "node:crypto";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ensureArtifact } from "#sandbox/artifacts.ts";
import type { ResolvedProfile } from "#sandbox/profiles.ts";
import { stageSandboxFiles } from "#sandbox/staging.ts";

async function mode(file: string): Promise<number> {
  const info = await stat(file);
  return info.mode & 0o777;
}

describe("stageSandboxFiles", () => {
  it("seeds the owned server icon even when the profile already supplies Paper", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "mc-icon-staging-"));
    const repoRoot = path.join(root, "repo");
    const icon = path.join("assets", "server-icon.png");
    await Bun.write(path.join(repoRoot, icon), "owned icon bytes");
    const profile: ResolvedProfile = {
      image: "example/paper@sha256:0",
      env: {},
      plugins: [],
      staged: [],
      pluginMount: "directory",
      seedData: false,
      serverIcon: icon,
      ports: [],
      defaultProvider: "docker",
      memory: { request: "1Gi", limit: "1Gi" },
    };
    const result = await stageSandboxFiles({
      dir: path.join(root, "sandbox"),
      cacheDir: path.join(root, "cache"),
      repoRoot,
      profile,
    });
    expect(result.seedFiles).toEqual([
      { source: path.join(repoRoot, icon), target: "server-icon.png" },
    ]);
    const seeded = result.seedFiles[0];
    if (seeded === undefined) throw new Error("Missing staged server icon");
    expect(await Bun.file(seeded.source).text()).toBe("owned icon bytes");
    await expect(
      stageSandboxFiles({
        dir: path.join(root, "other"),
        cacheDir: path.join(root, "cache"),
        repoRoot,
        profile: { ...profile, serverIcon: "missing.png" },
      }),
    ).rejects.toThrow("missing.png is missing");
  });
  it("stages a /plugins tree the image's unprivileged user can read", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "mc-staging-"));
    const repoRoot = path.join(root, "repo");
    const dir = path.join(root, "sandbox");
    await Bun.write(path.join(repoRoot, "out", "Plugin.jar"), "jar");
    await Bun.write(path.join(repoRoot, "config", "plugin.yml"), "a: 1\n");
    const profile: ResolvedProfile = {
      image: "example/paper@sha256:0",
      env: {},
      plugins: [],
      staged: [
        { kind: "repo-file", source: "out/Plugin.jar", target: "Plugin.jar" },
        {
          kind: "repo-file",
          source: "config/plugin.yml",
          target: path.join("Plugin", "config.yml"),
        },
      ],
      pluginMount: "directory",
      seedData: false,
      ports: [],
      defaultProvider: "docker",
      memory: { request: "1Gi", limit: "1Gi" },
    };

    const { pluginsDir, seedFiles } = await stageSandboxFiles({
      dir,
      cacheDir: path.join(root, "cache"),
      repoRoot,
      profile,
    });

    expect(seedFiles).toEqual([]);
    if (pluginsDir === null) {
      throw new Error("expected a plugins dir");
    }
    // Docker bind-mounts this tree at /plugins; the itzg image syncs it as
    // uid 1000, so every directory needs o+rx and every file o+r.
    if (process.platform === "win32") {
      const pluginsInfo = await stat(pluginsDir);
      const subInfo = await stat(path.join(pluginsDir, "Plugin"));
      expect(pluginsInfo.isDirectory()).toBe(true);
      expect(subInfo.isDirectory()).toBe(true);
      expect(await Bun.file(path.join(pluginsDir, "Plugin.jar")).text()).toBe(
        "jar",
      );
      expect(
        await Bun.file(path.join(pluginsDir, "Plugin", "config.yml")).text(),
      ).toBe("a: 1\n");
    } else {
      expect(await mode(pluginsDir)).toBe(0o755);
      expect(await mode(path.join(pluginsDir, "Plugin"))).toBe(0o755);
      expect((await mode(path.join(pluginsDir, "Plugin.jar"))) & 0o004).toBe(
        0o004,
      );
      expect(
        (await mode(path.join(pluginsDir, "Plugin", "config.yml"))) & 0o004,
      ).toBe(0o004);
    }
  });

  it("serializes concurrent shared-cache downloads so parallel callers download once without torn writes", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "mc-cache-lock-"));
    try {
      const payload = new TextEncoder().encode("paperclip-jar-bytes");
      const sha256 = createHash("sha256").update(payload).digest("hex");
      const jarPath = path.join(root, "cache", "paper-26.3.jar");
      let downloads = 0;
      const fetcher = async (): Promise<Uint8Array> => {
        downloads += 1;
        await Bun.sleep(60);
        return payload;
      };
      await Promise.all([
        ensureArtifact(
          jarPath,
          { url: "https://example.invalid/paper.jar", sha256 },
          fetcher,
        ),
        ensureArtifact(
          jarPath,
          { url: "https://example.invalid/paper.jar", sha256 },
          fetcher,
        ),
        ensureArtifact(
          jarPath,
          { url: "https://example.invalid/paper.jar", sha256 },
          fetcher,
        ),
      ]);
      expect(downloads).toBe(1);
      expect(await Bun.file(jarPath).text()).toBe("paperclip-jar-bytes");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
