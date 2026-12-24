import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { handleLlmCommand } from "#commands/llm.ts";
import {
  DEFAULT_GATEWAY_PROXY_URL,
  enableGatewayProxy,
  resolveGatewayProxyPaths,
  writeAtomicText,
} from "#lib/llm/proxy-env.ts";

let home = "";

beforeEach(async () => {
  home = await mkdtemp(path.join(tmpdir(), "direct-clis-"));
});

afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

async function proxyCommand(
  args: string[],
  platform: NodeJS.Platform,
  inherited: Record<string, string> = {},
): Promise<string> {
  const env = { HOME: home, USERPROFILE: home, ...inherited };
  const paths = resolveGatewayProxyPaths({ homeDir: home, platform: "linux" });
  await enableGatewayProxy({ paths });
  await writeAtomicText(paths.caCert, "ca");
  await writeAtomicText(paths.caBundle, "bundle");
  const lines: string[] = [];
  await handleLlmCommand("proxy", args, {
    paths,
    env,
    platform,
    callerHost: "macbook",
    stdout: (line) => {
      lines.push(line);
    },
  });
  return lines.join("\n");
}

const gatewayWithLogin = DEFAULT_GATEWAY_PROXY_URL.replace(
  "http://",
  "http://macbook:x@",
);

describe("CLIs that cannot trust the gateway CA", () => {
  it.each(["darwin", "win32"] as const)(
    "leaves ant direct on %s",
    async (platform) => {
      expect(await proxyCommand(["env", "ant"], platform)).toBe("");
      expect(
        await proxyCommand(["env", "ant", "--format", "json"], platform),
      ).toBe("{}");
    },
  );

  it("exempts ant's host from a proxy inherited from an agent session", async () => {
    const env = await proxyCommand(["env", "ant"], "darwin", {
      HTTPS_PROXY: gatewayWithLogin,
      NO_PROXY: "localhost,.internal.example",
    });
    expect(env.split("\n")).toEqual([
      "export NO_PROXY='localhost,.internal.example,api.anthropic.com'",
      "export no_proxy='localhost,.internal.example,api.anthropic.com'",
    ]);
  });

  it("keeps a different proxy that the caller configured", async () => {
    expect(
      await proxyCommand(["env", "ant"], "darwin", {
        HTTPS_PROXY: "http://proxy.example:3128",
      }),
    ).toBe("");
  });

  it("still proxies ant on Linux and every other CLI on macOS", async () => {
    expect(await proxyCommand(["env", "ant"], "linux")).toContain(
      "HTTPS_PROXY=",
    );
    for (const cli of ["claude", "codex", "grok", "agy", "muse", "browser-use"])
      expect(await proxyCommand(["env", cli], "darwin"), cli).toContain(
        "HTTPS_PROXY=",
      );
  });

  it("reports the gap in status", async () => {
    expect(await proxyCommand(["status"], "darwin")).toContain(
      "Not proxied:   ant (goes direct:",
    );
    expect(await proxyCommand(["status"], "linux")).not.toContain(
      "Not proxied",
    );
    expect(
      JSON.parse(await proxyCommand(["status", "--json"], "darwin")),
    ).toMatchObject({ directClis: [{ cli: "ant" }] });
  });
});
