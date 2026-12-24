import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { prepareTaskEnvironment } from "#evals/lib/env.ts";

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

describe("prepareTaskEnvironment", () => {
  it("preserves .toolkit/llm-gateway config and CA files in isolated HOME when present", async () => {
    const root = await makeTempDir("mc-eval-env-");
    const realHome = path.join(root, "real-home");
    const taskDir = path.join(root, "task");
    const worktree = path.join(root, "worktree");
    const gatewayDir = path.join(realHome, ".toolkit", "llm-gateway");
    await Promise.all([
      mkdir(gatewayDir, { recursive: true }),
      mkdir(taskDir, { recursive: true }),
      mkdir(worktree, { recursive: true }),
    ]);

    const configText = JSON.stringify({
      enabled: true,
      proxyUrl: "http://llm-proxy.tailnet-1a49.ts.net:8080",
      adminUrl: "https://llm-gateway.tailnet-1a49.ts.net",
    });
    const caPem =
      "-----BEGIN CERTIFICATE-----\nTESTCA\n-----END CERTIFICATE-----\n";
    const caBundlePem =
      "-----BEGIN CERTIFICATE-----\nROOT\n-----END CERTIFICATE-----\n" + caPem;
    await Promise.all([
      writeFile(path.join(gatewayDir, "config.json"), configText, "utf8"),
      writeFile(path.join(gatewayDir, "ca.pem"), caPem, "utf8"),
      writeFile(path.join(gatewayDir, "ca-bundle.pem"), caBundlePem, "utf8"),
    ]);

    const prepared = await prepareTaskEnvironment({
      taskDir,
      worktree,
      realHome,
      baseEnv: { PATH: "/usr/bin:/bin" },
    });

    const isolatedGatewayDir = path.join(
      prepared.home,
      ".toolkit",
      "llm-gateway",
    );
    expect(prepared.env["HOME"]).toBe(prepared.home);
    expect(
      await readFile(path.join(isolatedGatewayDir, "config.json"), "utf8"),
    ).toBe(configText);
    expect(
      await readFile(path.join(isolatedGatewayDir, "ca.pem"), "utf8"),
    ).toBe(caPem);
    expect(
      await readFile(path.join(isolatedGatewayDir, "ca-bundle.pem"), "utf8"),
    ).toBe(caBundlePem);

    // Isolated copy prevents eval tasks from mutating the host's real config.
    await writeFile(
      path.join(isolatedGatewayDir, "config.json"),
      '{"enabled":false}',
      "utf8",
    );
    expect(await readFile(path.join(gatewayDir, "config.json"), "utf8")).toBe(
      configText,
    );
  });

  it("succeeds cleanly when realHome has no .toolkit/llm-gateway directory", async () => {
    const root = await makeTempDir("mc-eval-env-empty-");
    const realHome = path.join(root, "real-home");
    const taskDir = path.join(root, "task");
    const worktree = path.join(root, "worktree");
    await Promise.all([
      mkdir(realHome, { recursive: true }),
      mkdir(taskDir, { recursive: true }),
      mkdir(worktree, { recursive: true }),
    ]);

    const prepared = await prepareTaskEnvironment({
      taskDir,
      worktree,
      realHome,
      baseEnv: { PATH: "/usr/bin:/bin" },
    });

    expect(
      await Bun.file(
        path.join(prepared.home, ".toolkit", "llm-gateway", "config.json"),
      ).exists(),
    ).toBe(false);
  });
});
