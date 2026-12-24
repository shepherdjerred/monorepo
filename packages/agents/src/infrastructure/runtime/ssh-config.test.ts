import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, test } from "vitest";
import type { RuntimeWorkerConfig } from "#domain/execution-runtime.ts";
import {
  buildRuntimeSshConfig,
  writeRuntimeSshConfig,
} from "#infrastructure/runtime/ssh-config.ts";

const MAC_WORKER: RuntimeWorkerConfig = {
  id: "karpathy",
  host: "karpathy.tailnet-1a49.ts.net",
  user: "jerred",
  port: 22,
  platform: "darwin",
  repoRoot: "/Users/jerred/git/monorepo",
  identityFile: "/var/run/secrets/ssh/id_ed25519",
  knownHostsFile: "/var/run/secrets/ssh/known_hosts",
};

const WIN_WORKER: RuntimeWorkerConfig = {
  id: "desktop",
  host: "desktop.tailnet-1a49.ts.net",
  user: "Jerred",
  port: 2222,
  platform: "win32",
  repoRoot: String.raw`C:\Users\Jerred\Git\monorepo`,
};

describe("runtime SSH config", () => {
  test("renders SOCKS5 proxy, ports, identity, and host key settings", () => {
    const config = buildRuntimeSshConfig([MAC_WORKER, WIN_WORKER], {
      socks5Proxy: "127.0.0.1:1055",
    });
    expect(config).toContain("Host karpathy\n");
    expect(config).toContain("  Port 22\n");
    expect(config).toContain("  StrictHostKeyChecking yes\n");
    expect(config).toContain(
      "  UserKnownHostsFile /var/run/secrets/ssh/known_hosts\n",
    );
    expect(config).toContain("  IdentitiesOnly yes\n");
    expect(config).toContain(
      "  IdentityFile /var/run/secrets/ssh/id_ed25519\n",
    );
    expect(config).toContain("  ProxyCommand nc -X 5 -x 127.0.0.1:1055 %h %p");
    expect(config).toContain("Host desktop\n");
    expect(config).toContain("  Port 2222\n");
    expect(config).toContain("  StrictHostKeyChecking accept-new\n");
  });

  test("rejects newline, control-char, host-alias, duplicate, and proxy injection", () => {
    expect(() =>
      buildRuntimeSshConfig([{ ...MAC_WORKER, host: "evil\nProxyCommand sh" }]),
    ).toThrow(/control chars/u);
    expect(() =>
      buildRuntimeSshConfig([{ ...MAC_WORKER, id: "bad host*" }]),
    ).toThrow(/Host alias/u);
    expect(() =>
      buildRuntimeSshConfig([MAC_WORKER], {
        socks5Proxy: "127.0.0.1:1055;id",
      }),
    ).toThrow(/host:port/u);
    expect(() =>
      buildRuntimeSshConfig([{ ...MAC_WORKER, identityFile: '/tmp/a\n"b' }]),
    ).toThrow(/control chars/u);
    expect(() => buildRuntimeSshConfig([MAC_WORKER, MAC_WORKER])).toThrow(
      /Duplicate/u,
    );
  });

  test("writes 0o700 dir and 0o600 config file", async () => {
    const parent = await mkdtemp(path.join(os.tmpdir(), "agents-ssh-"));
    try {
      const dir = path.join(parent, "ssh");
      const configPath = await writeRuntimeSshConfig(dir, [MAC_WORKER]);
      const dirStat = await stat(dir);
      const fileStat = await stat(configPath);
      expect(dirStat.mode & 0o777).toBe(0o700);
      expect(fileStat.mode & 0o777).toBe(0o600);
      expect(await readFile(configPath, "utf8")).toContain("Host karpathy");
    } finally {
      await rm(parent, { recursive: true, force: true });
    }
  });
});
