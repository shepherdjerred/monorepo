import { chmod, mkdir, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  defaultHostCliExecutor,
  validateHostCliRequest,
} from "#src/node/broker-executors.ts";
import { MC_KUBE_CONTEXT } from "#src/node/gates/mc-host-env.ts";
import { useTempDirFactory } from "#src/test-helpers.ts";

const makeTempDir = useTempDirFactory("iris-mc-env-");

function request(tool: "mc" | "ha" | "tracker" | "discord", args: string[]) {
  return {
    action: "host_cli" as const,
    sessionId: "home",
    idempotencyKey: `env-${tool}`,
    tool,
    args,
  };
}

async function irisHomeWithFakeToolkit(): Promise<string> {
  const home = await makeTempDir();
  await mkdir(path.join(home, "app"), { recursive: true });
  await mkdir(path.join(home, "secrets"), { recursive: true });
  await mkdir(path.join(home, "workspace"), { recursive: true });
  const toolkit = path.join(home, "app", "toolkit");
  await writeFile(toolkit, "#!/bin/sh\nexec /usr/bin/env\n");
  await chmod(toolkit, 0o755);
  await writeFile(
    path.join(home, "secrets", "env"),
    "MC_BRIDGE_TOKEN=fake-bridge-token\nHA_TOKEN=fake-ha-token\nDISCORD_STORM_BOT_TOKEN=fake-bot-token\n",
  );
  return home;
}

describe("mc host environment", () => {
  it("gives the bridge token and cluster bootstrap to mc alone", async () => {
    const home = await irisHomeWithFakeToolkit();
    const workspace = path.join(home, "workspace");
    const envOf = async (tool: "mc" | "ha" | "tracker" | "discord") => {
      const result = await defaultHostCliExecutor(
        request(tool, ["status"]),
        workspace,
        { irisHome: home },
      );
      expect(result.ok).toBe(true);
      return (result.stdout ?? "").split("\n");
    };

    const mc = await envOf("mc");
    expect(mc).toEqual(
      expect.arrayContaining([
        "MC_BRIDGE_TOKEN=fake-bridge-token",
        `TOOLKIT_MC_RUNTIME_ROOT=${home}/app/mc-runtime`,
        "MC_KUBE_IDENTITY=direct",
        `MC_KUBE_CONTEXT=${MC_KUBE_CONTEXT}`,
        `MC_KUBE_CONFIG=${home}/secrets/mc-harness.kubeconfig`,
      ]),
    );
    expect(mc.join("\n")).not.toContain("fake-ha-token");
    for (const tool of ["ha", "tracker", "discord"] as const) {
      const env = await envOf(tool);
      expect(env.join("\n")).not.toContain("fake-bridge-token");
      expect(env.join("\n")).not.toContain("mc-harness.kubeconfig");
      expect(env.includes("DISCORD_STORM_BOT_TOKEN=fake-bot-token")).toBe(
        tool === "discord",
      );
    }
    expect(mc.join("\n")).not.toContain("fake-bot-token");
  });

  it("keeps mc output files inside the workspace", async () => {
    const home = await irisHomeWithFakeToolkit();
    const workspace = path.join(home, "workspace");
    const secret = path.join(home, "secrets", "env");
    await symlink(secret, path.join(workspace, "link.log"));
    await symlink(
      path.join(home, "secrets", "not-there"),
      path.join(workspace, "dangling.log"),
    );
    for (const out of [
      ["--out-dir", path.join(home, "secrets")],
      [`--out-dir=${path.join(home, "secrets")}`],
      ["--out", "link.log"],
      ["--out", "dangling.log"],
    ]) {
      expect(
        await validateHostCliRequest(
          request("mc", ["files", "get", "logs/latest.log", ...out]),
          workspace,
        ),
      ).toContain("must stay inside the Iris workspace");
    }
    expect(
      await validateHostCliRequest(
        request("mc", ["files", "get", "logs/latest.log", "--out", "new.log"]),
        workspace,
      ),
    ).toBeNull();
  });
});
