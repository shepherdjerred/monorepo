import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { handleLlmCommand } from "#commands/llm.ts";
import {
  detectInstalledClis,
  resolveHeartbeatToolkitVersion,
  sendFleetHeartbeat,
  stripAgentBinFromPath,
} from "#lib/llm/fleet-heartbeat.ts";
import {
  syncGatewayCa,
  validateCertificatePem,
  type ProxyCommandRunner,
} from "#lib/llm/proxy-ca.ts";
import {
  buildProxyAuthPassword,
  gatewayCallerHost,
  withGatewayProxyAuth,
} from "#lib/llm/proxy-auth.ts";
import {
  buildGatewayProxyEnv,
  DEFAULT_GATEWAY_ADMIN_URL,
  DEFAULT_GATEWAY_PROXY_URL,
  disableGatewayProxy,
  enableGatewayProxy,
  formatGatewayProxyEnv,
  GATEWAY_NO_PROXY,
  gatewayProxyStatus,
  resolveGatewayProxyPaths,
} from "#lib/llm/proxy-env.ts";

const WINDOWS_PROFILE_URL = new URL(
  "../../../../dotfiles-windows/Documents/PowerShell/Microsoft.PowerShell_profile.ps1",
  import.meta.url,
);

function caseVariantKeyPairs(record: Record<string, string>): string[] {
  const firstByFold = new Map<string, string>();
  const pairs: string[] = [];
  for (const key of Object.keys(record)) {
    const fold = key.toLowerCase();
    const existing = firstByFold.get(fold);
    if (existing === undefined) {
      firstByFold.set(fold, key);
    } else {
      pairs.push(`${existing}/${key}`);
    }
  }
  return pairs;
}

const SAMPLE_ROOT_PEM = `-----BEGIN CERTIFICATE-----\n${"AAAA".repeat(12)}\n-----END CERTIFICATE-----`;
const SAMPLE_GATEWAY_CA_PEM = `-----BEGIN CERTIFICATE-----\n${"BBBB".repeat(12)}\n-----END CERTIFICATE-----`;

const tempDirs: string[] = [];

async function makeTempHome(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "toolkit-llm-proxy-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  process.exitCode = 0;
  await Promise.all(
    tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

describe("resolveGatewayProxyPaths", () => {
  it("resolves POSIX paths from HOME and Windows paths from USERPROFILE", () => {
    expect(
      resolveGatewayProxyPaths({
        platform: "darwin",
        env: {
          HOME: "/Users/alice",
          USERPROFILE: String.raw`C:\Users\ignored`,
        },
      }),
    ).toEqual({
      home: "/Users/alice",
      root: "/Users/alice/.toolkit/llm-gateway",
      configFile: "/Users/alice/.toolkit/llm-gateway/config.json",
      caCert: "/Users/alice/.toolkit/llm-gateway/ca.pem",
      caBundle: "/Users/alice/.toolkit/llm-gateway/ca-bundle.pem",
    });

    expect(
      resolveGatewayProxyPaths({
        platform: "win32",
        env: {
          USERPROFILE: String.raw`C:\Users\Jerred`,
          HOME: "/c/Users/Jerred",
        },
      }),
    ).toEqual({
      home: String.raw`C:\Users\Jerred`,
      root: String.raw`C:\Users\Jerred\.toolkit\llm-gateway`,
      configFile: String.raw`C:\Users\Jerred\.toolkit\llm-gateway\config.json`,
      caCert: String.raw`C:\Users\Jerred\.toolkit\llm-gateway\ca.pem`,
      caBundle: String.raw`C:\Users\Jerred\.toolkit\llm-gateway\ca-bundle.pem`,
    });
  });
});

describe("buildGatewayProxyEnv", () => {
  const posixPaths = resolveGatewayProxyPaths({
    homeDir: "/home/dev",
    platform: "linux",
  });

  it("emits proxy with host:x fallback and NODE_EXTRA_CA_CERTS for claude", () => {
    expect(DEFAULT_GATEWAY_PROXY_URL).toBe(
      "http://llm-proxy.tailnet-1a49.ts.net:8080",
    );
    const tagged = "http://macbook:x@llm-proxy.tailnet-1a49.ts.net:8080";
    expect(
      buildGatewayProxyEnv("claude", {
        paths: posixPaths,
        callerHost: "macbook",
      }),
    ).toEqual({
      HTTPS_PROXY: tagged,
      https_proxy: tagged,
      HTTP_PROXY: tagged,
      http_proxy: tagged,
      NO_PROXY: GATEWAY_NO_PROXY,
      no_proxy: GATEWAY_NO_PROXY,
      NODE_EXTRA_CA_CERTS: "/home/dev/.toolkit/llm-gateway/ca.pem",
    });
  });

  it("emits CODEX_CA_CERTIFICATE for codex", () => {
    const env = buildGatewayProxyEnv("codex", {
      paths: posixPaths,
      proxyUrl: "http://127.0.0.1:9090",
      callerHost: "karpathy",
    });
    expect(env["HTTPS_PROXY"]).toBe("http://karpathy:x@127.0.0.1:9090");
    expect(env["CODEX_CA_CERTIFICATE"]).toBe(
      "/home/dev/.toolkit/llm-gateway/ca.pem",
    );
    expect(env["SSL_CERT_FILE"]).toBeUndefined();
  });

  it("emits SSL_CERT_FILE and REQUESTS_CA_BUNDLE for agy and muse", () => {
    for (const cli of ["agy", "muse"] as const) {
      const env = buildGatewayProxyEnv(cli, { paths: posixPaths });
      expect(env["SSL_CERT_FILE"]).toBe(
        "/home/dev/.toolkit/llm-gateway/ca-bundle.pem",
      );
      expect(env["REQUESTS_CA_BUNDLE"]).toBe(
        "/home/dev/.toolkit/llm-gateway/ca-bundle.pem",
      );
      expect(env["GROK_EXTRA_CA_BUNDLE"]).toBeUndefined();
      expect(env["NODE_EXTRA_CA_CERTS"]).toBeUndefined();
      expect(env["NO_PROXY"]).toBe(GATEWAY_NO_PROXY);
      expect(env["no_proxy"]).toBe(GATEWAY_NO_PROXY);
    }
  });

  it("emits GROK_EXTRA_CA_BUNDLE and NODE_EXTRA_CA_CERTS alongside bundle vars for grok and normalizes agent alias", () => {
    for (const cli of ["grok", "agent"] as const) {
      const env = buildGatewayProxyEnv(cli, {
        paths: posixPaths,
        callerHost: "macbook",
        launchId: "launch-grok-1",
      });
      expect(env["GROK_EXTRA_CA_BUNDLE"]).toBe(
        "/home/dev/.toolkit/llm-gateway/ca.pem",
      );
      expect(env["NODE_EXTRA_CA_CERTS"]).toBe(
        "/home/dev/.toolkit/llm-gateway/ca.pem",
      );
      expect(env["SSL_CERT_FILE"]).toBe(
        "/home/dev/.toolkit/llm-gateway/ca-bundle.pem",
      );
      expect(env["REQUESTS_CA_BUNDLE"]).toBe(
        "/home/dev/.toolkit/llm-gateway/ca-bundle.pem",
      );
      expect(env["GROK_EXTRA_CA_BUNDLE"]).not.toBe(env["SSL_CERT_FILE"]);
      expect(parseProxyUrlLikeGateway(env["HTTPS_PROXY"] ?? "")).toMatchObject({
        host: "macbook",
        launchId: "launch-grok-1",
        v1Payload: "v1.lid=launch-grok-1.cli=grok",
      });
    }
  });

  it("emits proxy and CA env vars for ant and browser-use CLIs", () => {
    for (const cli of ["ant", "browser-use"] as const) {
      const env = buildGatewayProxyEnv(cli, {
        paths: posixPaths,
        callerHost: "karpathy",
        launchId: "launch-tool-1",
      });
      expect(env["HTTPS_PROXY"]).toContain("karpathy:");
      expect(env["HTTP_PROXY"]).toBe(env["HTTPS_PROXY"]);
      expect(env["NO_PROXY"]).toBe(GATEWAY_NO_PROXY);
      expect(env["no_proxy"]).toBe(GATEWAY_NO_PROXY);
      expect(env["SSL_CERT_FILE"]).toBe(posixPaths.caBundle);
      expect(env["REQUESTS_CA_BUNDLE"]).toBe(posixPaths.caBundle);
      expect(env["CURL_CA_BUNDLE"]).toBe(posixPaths.caBundle);
      expect(env["NODE_EXTRA_CA_CERTS"]).toBe(posixPaths.caCert);
      expect(parseProxyUrlLikeGateway(env["HTTPS_PROXY"] ?? "")).toMatchObject({
        host: "karpathy",
        launchId: "launch-tool-1",
        v1Payload: `v1.lid=launch-tool-1.cli=${cli}`,
      });
    }
  });
});

describe("formatGatewayProxyEnv", () => {
  const certPath = [String.raw`C:\Users\a'b`, ".toolkit", "ca.pem"].join("\\");
  const sample = {
    HTTPS_PROXY: DEFAULT_GATEWAY_PROXY_URL,
    NODE_EXTRA_CA_CERTS: certPath,
  };

  it("formats sh, fish, powershell, and json with proper shell quoting", () => {
    expect(formatGatewayProxyEnv(sample, "sh")).toBe(
      [
        `export HTTPS_PROXY='${DEFAULT_GATEWAY_PROXY_URL}'`,
        String.raw`export NODE_EXTRA_CA_CERTS='C:\Users\a'\''b\.toolkit\ca.pem'`,
      ].join("\n"),
    );
    expect(formatGatewayProxyEnv(sample, "fish")).toBe(
      [
        `set -gx HTTPS_PROXY '${DEFAULT_GATEWAY_PROXY_URL}'`,
        String.raw`set -gx NODE_EXTRA_CA_CERTS 'C:\\Users\\a\'b\\.toolkit\\ca.pem'`,
      ].join("\n"),
    );
    expect(formatGatewayProxyEnv(sample, "powershell")).toBe(
      [
        `$env:HTTPS_PROXY = '${DEFAULT_GATEWAY_PROXY_URL}'`,
        String.raw`$env:NODE_EXTRA_CA_CERTS = 'C:\Users\a''b\.toolkit\ca.pem'`,
      ].join("\n"),
    );
    expect(formatGatewayProxyEnv(sample, "cmd")).toBe(
      [
        `HTTPS_PROXY=${DEFAULT_GATEWAY_PROXY_URL}`,
        String.raw`NODE_EXTRA_CA_CERTS=C:\Users\a'b\.toolkit\ca.pem`,
      ].join("\n"),
    );
    expect(() =>
      formatGatewayProxyEnv({ HTTPS_PROXY: 'bad"quote' }, "cmd"),
    ).toThrow("Unsupported control or quote character");
    const parsed = z
      .record(z.string(), z.string())
      .parse(JSON.parse(formatGatewayProxyEnv(sample, "json")));
    expect(parsed).toEqual(sample);
  });
});

describe("gateway proxy JSON and the Windows profile", () => {
  const posixPaths = resolveGatewayProxyPaths({
    homeDir: "/home/dev",
    platform: "linux",
  });

  it("emits case-variant proxy keys and the profile parses them with -AsHashTable", async () => {
    const env = buildGatewayProxyEnv("muse", {
      paths: posixPaths,
      callerHost: "desktop",
    });
    const parsed = z
      .record(z.string(), z.string())
      .parse(JSON.parse(formatGatewayProxyEnv(env, "json")));
    expect(caseVariantKeyPairs(parsed)).toEqual([
      "HTTPS_PROXY/https_proxy",
      "HTTP_PROXY/http_proxy",
      "NO_PROXY/no_proxy",
    ]);
    expect(parsed["https_proxy"]).toBe(
      "http://desktop:x@llm-proxy.tailnet-1a49.ts.net:8080",
    );
    expect(parsed["SSL_CERT_FILE"]).toBe(posixPaths.caBundle);
    expect(parsed["REQUESTS_CA_BUNDLE"]).toBe(posixPaths.caBundle);

    const profile = await Bun.file(WINDOWS_PROFILE_URL).text();
    const launchAssign = profile.indexOf("$set['AGENT_LAUNCH_ID'] = $launchId");
    const start = profile.indexOf("llm proxy env $Name --format json");
    const end = profile.indexOf("$saved = @{}", start);
    expect(launchAssign).toBeGreaterThanOrEqual(0);
    expect(start).toBeGreaterThan(launchAssign);
    expect(end).toBeGreaterThan(start);
    const block = profile
      .slice(launchAssign, end)
      .split(/\r?\n/u)
      .filter((line) => !line.trimStart().startsWith("#"))
      .join("\n");
    expect(block).toContain("'--launch-id', $launchId");
    expect(block).toContain("'--terminal-id', $terminal");
    expect(block).toMatch(/ConvertFrom-Json -AsHashtable/iu);
    expect(block).not.toMatch(/ConvertFrom-Json(?! -AsHashtable)/iu);
  });

  describe.skipIf(process.platform !== "win32")(
    "PowerShell ConvertFrom-Json",
    () => {
      it("rejects those keys unless -AsHashTable is set", async () => {
        const env = buildGatewayProxyEnv("muse", {
          paths: posixPaths,
          callerHost: "desktop",
        });
        const json = formatGatewayProxyEnv(env, "json");
        const dir = await makeTempHome();
        const jsonPath = path.join(dir, "proxy.json");
        const scriptPath = path.join(dir, "parse.ps1");
        await writeFile(jsonPath, json, "utf8");
        await writeFile(
          scriptPath,
          [
            "param([Parameter(Mandatory = $true)][string] $Path)",
            "$ErrorActionPreference = 'Stop'",
            "$json = (Get-Content -LiteralPath $Path -Raw).Trim()",
            "$threw = $false",
            "try { $null = $json | ConvertFrom-Json } catch {",
            "    if ($_.Exception.Message -notlike '*different casing*') { throw }",
            "    $threw = $true",
            "}",
            "if (-not $threw) { throw 'ConvertFrom-Json accepted keys that differ only by case' }",
            "$parsed = $json | ConvertFrom-Json -AsHashTable",
            "$names = @($parsed.Keys)",
            "foreach ($required in @('HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'NO_PROXY', 'no_proxy')) {",
            "    $present = $false",
            "    foreach ($name in $names) {",
            "        if ([string]::Equals($name, $required, [StringComparison]::Ordinal)) { $present = $true }",
            "    }",
            '    if (-not $present) { throw "missing $required" }',
            "}",
            "$set = @{}",
            "foreach ($key in $names) { $set[$key] = [string]$parsed[$key] }",
            "@{",
            "    HTTPS_PROXY = [string]$set['HTTPS_PROXY']",
            "    HTTP_PROXY = [string]$set['HTTP_PROXY']",
            "    NO_PROXY = [string]$set['NO_PROXY']",
            "    SSL_CERT_FILE = [string]$set['SSL_CERT_FILE']",
            "    REQUESTS_CA_BUNDLE = [string]$set['REQUESTS_CA_BUNDLE']",
            "} | ConvertTo-Json -Compress",
            "",
          ].join("\n"),
          "utf8",
        );
        const proc = Bun.spawnSync(
          ["pwsh", "-NoLogo", "-NoProfile", "-File", scriptPath, jsonPath],
          { stdout: "pipe", stderr: "pipe", windowsHide: true },
        );
        expect(proc.exitCode, proc.stderr.toString()).toBe(0);
        const merged = z
          .object({
            HTTPS_PROXY: z.string(),
            HTTP_PROXY: z.string(),
            NO_PROXY: z.string(),
            SSL_CERT_FILE: z.string(),
            REQUESTS_CA_BUNDLE: z.string(),
          })
          .parse(JSON.parse(proc.stdout.toString()));
        expect(merged).toEqual({
          HTTPS_PROXY: "http://desktop:x@llm-proxy.tailnet-1a49.ts.net:8080",
          HTTP_PROXY: "http://desktop:x@llm-proxy.tailnet-1a49.ts.net:8080",
          NO_PROXY: GATEWAY_NO_PROXY,
          SSL_CERT_FILE: posixPaths.caBundle,
          REQUESTS_CA_BUNDLE: posixPaths.caBundle,
        });
      });
    },
  );
});

describe("syncGatewayCa", () => {
  it("validates PEM certificate boundaries and rejects non-cert payloads", () => {
    expect(validateCertificatePem(`  ${SAMPLE_GATEWAY_CA_PEM}\r\n`)).toBe(
      `${SAMPLE_GATEWAY_CA_PEM}\n`,
    );
    expect(() => validateCertificatePem("<html>error</html>")).toThrow(
      "not a valid PEM certificate",
    );
    expect(() =>
      validateCertificatePem(
        "-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----",
      ),
    ).toThrow("not a valid PEM certificate");
    expect(() =>
      validateCertificatePem("-----BEGIN CERTIFICATE-----\nabc"),
    ).toThrow("not a valid PEM certificate");
  });

  it("fetches ca.pem and concatenates macOS system roots via security", async () => {
    const home = await makeTempHome();
    const paths = resolveGatewayProxyPaths({ homeDir: home });
    const seenUrls: string[] = [];
    const seenArgvs: (readonly string[])[] = [];
    const runner: ProxyCommandRunner = async (argv) => {
      seenArgvs.push(argv);
      return { exitCode: 0, stdout: `${SAMPLE_ROOT_PEM}\n`, stderr: "" };
    };
    const result = await syncGatewayCa({
      adminUrl: "https://llm-gateway.tailnet-1a49.ts.net/",
      paths,
      platform: "darwin",
      fetchImpl: async (url) => {
        seenUrls.push(url);
        return new Response(SAMPLE_GATEWAY_CA_PEM, { status: 200 });
      },
      runner,
    });

    expect(seenUrls).toEqual([
      "https://llm-gateway.tailnet-1a49.ts.net/ca.pem",
    ]);
    expect(seenArgvs).toEqual([
      [
        "/usr/bin/security",
        "find-certificate",
        "-a",
        "-p",
        "/System/Library/Keychains/SystemRootCertificates.keychain",
      ],
    ]);
    expect(result.certificateCount).toBe(2);
    const certText = await readFile(paths.caCert, "utf8");
    const bundleText = await readFile(paths.caBundle, "utf8");
    expect(certText).toBe(`${SAMPLE_GATEWAY_CA_PEM}\n`);
    expect(bundleText).toBe(`${SAMPLE_ROOT_PEM}\n${SAMPLE_GATEWAY_CA_PEM}\n`);
  });

  it("uses Linux fallback bundle path and Windows PowerShell runner", async () => {
    const home = await makeTempHome();
    const linuxPaths = resolveGatewayProxyPaths({
      homeDir: path.join(home, "linux"),
    });
    const checked: string[] = [];
    const linuxResult = await syncGatewayCa({
      paths: linuxPaths,
      platform: "linux",
      fetchImpl: async () =>
        new Response(SAMPLE_GATEWAY_CA_PEM, { status: 200 }),
      readFileText: async (filePath) => {
        checked.push(filePath);
        return filePath === "/etc/pki/tls/certs/ca-bundle.crt"
          ? SAMPLE_ROOT_PEM
          : null;
      },
    });
    expect(checked).toEqual([
      "/etc/ssl/certs/ca-certificates.crt",
      "/etc/pki/tls/certs/ca-bundle.crt",
    ]);
    expect(linuxResult.certificateCount).toBe(2);

    const winPaths = resolveGatewayProxyPaths({
      homeDir: path.join(home, "win"),
    });
    const winArgvs: (readonly string[])[] = [];
    const winResult = await syncGatewayCa({
      paths: winPaths,
      platform: "win32",
      fetchImpl: async () =>
        new Response(SAMPLE_GATEWAY_CA_PEM, { status: 200 }),
      runner: async (argv) => {
        winArgvs.push(argv);
        return {
          exitCode: 0,
          stdout: `${SAMPLE_ROOT_PEM.replaceAll("\n", "\r\n")}\r\n`,
          stderr: "",
        };
      },
    });
    expect(winArgvs[0]?.[0]).toBe("powershell");
    expect(winArgvs[0]?.at(-1)).toContain(String.raw`Cert:\LocalMachine\Root`);
    expect(winResult.certificateCount).toBe(2);
    expect(await readFile(winPaths.caBundle, "utf8")).toBe(
      `${SAMPLE_ROOT_PEM}\n${SAMPLE_GATEWAY_CA_PEM}\n`,
    );
  });

  it("fails loudly on HTTP errors from adminUrl", async () => {
    const home = await makeTempHome();
    const paths = resolveGatewayProxyPaths({ homeDir: home });
    await expect(
      syncGatewayCa({
        paths,
        platform: "linux",
        fetchImpl: async () => new Response("Not Found", { status: 404 }),
        readFileText: async () => SAMPLE_ROOT_PEM,
      }),
    ).rejects.toThrow("HTTP 404");
  });
});

function createCliTestDeps(
  env: Record<string, string>,
  extra: { readonly callerHost?: string } = {},
) {
  const paths = resolveGatewayProxyPaths({ env });
  const out: string[] = [];
  const err: string[] = [];
  return {
    paths,
    out,
    err,
    deps: {
      paths,
      env,
      ...extra,
      platform: "linux" as const,
      fetchImpl: async () =>
        new Response(SAMPLE_GATEWAY_CA_PEM, { status: 200 }),
      readFileText: async () => SAMPLE_ROOT_PEM,
      stdout: (line: string) => {
        out.push(line);
      },
      stderr: (line: string) => {
        err.push(line);
      },
    },
  };
}

describe("config enable/disable/status and CLI handler", () => {
  it("roundtrips enable, status, disable, and env override in isolated HOME/USERPROFILE", async () => {
    const home = await makeTempHome();
    const env = { HOME: home, USERPROFILE: home };
    const paths = resolveGatewayProxyPaths({ env });

    const initial = await gatewayProxyStatus({ paths, env });
    expect(initial).toMatchObject({
      configExists: false,
      enabled: false,
      effectiveEnabled: false,
      proxyUrl: DEFAULT_GATEWAY_PROXY_URL,
      adminUrl: DEFAULT_GATEWAY_ADMIN_URL,
    });

    const enabled = await enableGatewayProxy({
      paths,
      proxyUrl: "http://proxy.internal:8080",
      adminUrl: "https://admin.internal",
    });
    expect(enabled).toEqual({
      enabled: true,
      proxyUrl: "http://proxy.internal:8080",
      adminUrl: "https://admin.internal",
    });

    const activeStatus = await gatewayProxyStatus({ paths, env });
    expect(activeStatus.effectiveEnabled).toBe(true);
    const disabledConfig = await disableGatewayProxy({ paths });
    expect(disabledConfig.enabled).toBe(false);

    const overridden = await gatewayProxyStatus({
      paths,
      env: { ...env, LLM_GATEWAY_PROXY_URL: "http://override.local:8888" },
    });
    expect(overridden).toMatchObject({
      enabled: false,
      effectiveEnabled: true,
      proxyUrl: "http://override.local:8888",
    });
  });

  it("uses an explicit caller tag even when hostname lookup and URL decoding would fail", async () => {
    const home = await makeTempHome();
    const proxyUrl = "http://dev%box@proxy.internal:8080";
    const env = {
      HOME: home,
      USERPROFILE: home,
      LLM_GATEWAY_PROXY_URL: proxyUrl,
    };
    const hostname = vi.spyOn(os, "hostname").mockReturnValue("...");
    try {
      const status = await gatewayProxyStatus({ env });
      expect(status.callerHost).toBe("dev%box");
      expect(
        buildGatewayProxyEnv("claude", { proxyUrl, env })["HTTPS_PROXY"],
      ).toBe("http://dev%box:x@proxy.internal:8080");
      expect(hostname).not.toHaveBeenCalled();
    } finally {
      hostname.mockRestore();
    }
  });

  it("drives toolkit llm proxy CLI verbs end-to-end", async () => {
    const home = await makeTempHome();
    const { paths, out, err, deps } = createCliTestDeps({
      HOME: home,
      USERPROFILE: home,
    });

    await handleLlmCommand("proxy", ["env", "claude", "--format", "sh"], deps);
    expect(out).toEqual([]);
    await handleLlmCommand(
      "proxy",
      ["env", "claude", "--format", "json"],
      deps,
    );
    expect(out).toEqual(["{}"]);

    out.length = 0;
    await handleLlmCommand("proxy", ["enable"], deps);
    await handleLlmCommand("proxy", ["env", "grok", "--format", "sh"], deps);
    expect(process.exitCode).toBe(1);
    expect(err.join("\n")).toContain("toolkit llm proxy sync-ca");

    process.exitCode = undefined;
    out.length = 0;
    err.length = 0;
    await handleLlmCommand("proxy", ["sync-ca"], deps);
    expect(out.join("\n")).toContain("Synced gateway CA");

    out.length = 0;
    await handleLlmCommand("proxy", ["env", "grok", "--format", "json"], deps);
    const grokEnv = z
      .record(z.string(), z.string())
      .parse(JSON.parse(out.join("\n")));
    expect(grokEnv["GROK_EXTRA_CA_BUNDLE"]).toBe(paths.caCert);
    expect(grokEnv["NODE_EXTRA_CA_CERTS"]).toBe(paths.caCert);
    expect(grokEnv["SSL_CERT_FILE"]).toBe(paths.caBundle);
    expect(grokEnv["REQUESTS_CA_BUNDLE"]).toBe(paths.caBundle);

    out.length = 0;
    await handleLlmCommand(
      "proxy",
      ["env", "--cli", "agent", "--format", "json"],
      deps,
    );
    const agentEnv = z
      .record(z.string(), z.string())
      .parse(JSON.parse(out.join("\n")));
    expect(agentEnv).toEqual(grokEnv);

    // Removing ca.pem must fail closed for grok even when ca-bundle.pem exists.
    await rm(paths.caCert);
    out.length = 0;
    err.length = 0;
    await handleLlmCommand("proxy", ["env", "grok", "--format", "sh"], deps);
    expect(process.exitCode).toBe(1);
    expect(err.join("\n")).toContain(paths.caCert);
    process.exitCode = 0;
    await handleLlmCommand("proxy", ["sync-ca"], deps);

    out.length = 0;
    await handleLlmCommand("proxy", ["status", "--json"], deps);
    const statusJson = z
      .object({
        enabled: z.boolean(),
        ca: z.object({ certExists: z.boolean(), bundleExists: z.boolean() }),
      })
      .parse(JSON.parse(out.join("\n")));
    expect(statusJson.enabled).toBe(true);
    expect(statusJson.ca.certExists).toBe(true);
    expect(statusJson.ca.bundleExists).toBe(true);

    out.length = 0;
    await handleLlmCommand("proxy", ["disable"], deps);
    expect(out.join("\n")).toContain("Disabled LLM gateway proxy");
  });
});

/**
 * Mirrors `packages/llm-gateway/src/attribution.rs::extract_caller_identity_from_proxy_auth`
 * after a standard HTTP client decodes URL userinfo and sends `Proxy-Authorization: Basic ...`.
 */
function parseV1TokensLikeGateway(rest: string): {
  launchId: string | null;
  hcTerminal: string | null;
  agentKey: string | null;
} {
  let launchId: string | null = null;
  let hcTerminal: string | null = null;
  let agentKey: string | null = null;
  for (const token of rest.split(".")) {
    const eq = token.indexOf("=");
    if (eq === -1) continue;
    const key = token.slice(0, eq);
    const value = decodeURIComponent(token.slice(eq + 1));
    if (key === "lid" && value.length <= 128 && /^[\w.:-]+$/u.test(value)) {
      launchId = value;
    } else if (
      key === "tid" &&
      value.length <= 64 &&
      /^[\w/:-]+$/u.test(value)
    ) {
      hcTerminal = value;
    } else if (
      key === "ak" &&
      value.length <= 160 &&
      /^[\w.:-]+$/u.test(value)
    ) {
      agentKey = value;
    }
  }
  return { launchId, hcTerminal, agentKey };
}

function parseProxyUrlLikeGateway(proxyUrl: string): {
  readonly host: string;
  readonly launchId: string | null;
  readonly hcTerminal: string | null;
  readonly agentKey: string | null;
  readonly v1Payload: string;
} {
  const url = new URL(proxyUrl);
  const user = decodeURIComponent(url.username);
  const pass = decodeURIComponent(url.password);
  const header = `Basic ${Buffer.from(`${user}:${pass}`, "utf8").toString("base64")}`;
  const decoded = Buffer.from(header.slice("Basic ".length), "base64").toString(
    "utf8",
  );
  const colon = decoded.indexOf(":");
  const host = (colon === -1 ? decoded : decoded.slice(0, colon)).trim();
  const v1Payload = colon === -1 ? "" : decoded.slice(colon + 1).trim();
  const parsed = v1Payload.startsWith("v1.")
    ? parseV1TokensLikeGateway(v1Payload.slice(3))
    : { launchId: null, hcTerminal: null, agentKey: null };
  return { host, ...parsed, v1Payload };
}

describe("Proxy-Authorization v1 attribution", () => {
  const posixPaths = resolveGatewayProxyPaths({
    homeDir: "/home/dev",
    platform: "linux",
  });

  it("round-trips launchId, terminalId, and agentKey through llm-gateway attribution rules", () => {
    const env = buildGatewayProxyEnv("agy", {
      paths: posixPaths,
      callerHost: "macbook",
      launchId: "bb646fad-ef36-4ede-b4e0-f60a2d5383e6",
      terminalId: "karpathy/t16w",
      agentKey: "antigravity:7aff7171.sub-1",
    });
    const parsed = parseProxyUrlLikeGateway(env["HTTPS_PROXY"] ?? "");
    expect(parsed).toEqual({
      host: "macbook",
      launchId: "bb646fad-ef36-4ede-b4e0-f60a2d5383e6",
      hcTerminal: "karpathy/t16w",
      agentKey: "antigravity:7aff7171.sub-1",
      v1Payload:
        "v1.lid=bb646fad-ef36-4ede-b4e0-f60a2d5383e6.tid=karpathy/t16w.ak=antigravity:7aff7171%2Esub-1.cli=agy",
    });
    expect(env["https_proxy"]).toBe(env["HTTPS_PROXY"]);
    expect(env["HTTP_PROXY"]).toBe(env["HTTPS_PROXY"]);
    expect(env["http_proxy"]).toBe(env["HTTPS_PROXY"]);
  });

  it("preserves existing username in proxyUrl while rewriting password for v1 attribution", () => {
    const tagged = withGatewayProxyAuth(
      "http://custom-host:x@llm-proxy.tailnet-1a49.ts.net:8080",
      {
        cli: "claude",
        callerHost: "ignored-host",
        launchId: "launch-1",
        terminalId: "t9",
      },
    );
    expect(parseProxyUrlLikeGateway(tagged)).toEqual({
      host: "custom-host",
      launchId: "launch-1",
      hcTerminal: "t9",
      agentKey: null,
      v1Payload: "v1.lid=launch-1.tid=t9.cli=claude",
    });
  });

  it("falls back to x and preserves custom credentials when no attribution tokens are passed", () => {
    expect(buildProxyAuthPassword("claude")).toBe("x");
    expect(
      withGatewayProxyAuth("http://custom-host:secret@proxy.internal:8080", {
        cli: "claude",
      }),
    ).toBe("http://custom-host:secret@proxy.internal:8080");
    expect(gatewayCallerHost("MacBook-Pro.local")).toBe("macbook-pro");
  });

  it("drops invalid or overlong attribution tokens safely without dropping host", () => {
    const env = buildGatewayProxyEnv("codex", {
      paths: posixPaths,
      callerHost: "karpathy",
      launchId: "a".repeat(129),
      terminalId: "bad$term",
      agentKey: "codex:valid-key",
    });
    expect(parseProxyUrlLikeGateway(env["HTTPS_PROXY"] ?? "")).toEqual({
      host: "karpathy",
      launchId: null,
      hcTerminal: null,
      agentKey: "codex:valid-key",
      v1Payload: "v1.ak=codex:valid-key.cli=codex",
    });

    const allBad = buildGatewayProxyEnv("codex", {
      paths: posixPaths,
      callerHost: "karpathy",
      launchId: "has space",
      terminalId: "bad$term",
      agentKey: "slash/invalid",
    });
    expect(parseProxyUrlLikeGateway(allBad["HTTPS_PROXY"] ?? "")).toEqual({
      host: "karpathy",
      launchId: null,
      hcTerminal: null,
      agentKey: null,
      v1Payload: "x",
    });
  });

  it("accepts CLI flags and env fallbacks in toolkit llm proxy env", async () => {
    const home = await makeTempHome();
    const { out, deps } = createCliTestDeps(
      {
        HOME: home,
        USERPROFILE: home,
        AGENT_LAUNCH_ID: "env-launch-1",
        HC_TERMINAL_ID: "t4a",
      },
      { callerHost: "macbook" },
    );

    await handleLlmCommand("proxy", ["enable"], deps);
    await handleLlmCommand("proxy", ["sync-ca"], deps);

    out.length = 0;
    await handleLlmCommand(
      "proxy",
      ["env", "claude", "--format", "json"],
      deps,
    );
    const fromEnv = z
      .record(z.string(), z.string())
      .parse(JSON.parse(out.join("\n")));
    expect(parseProxyUrlLikeGateway(fromEnv["HTTPS_PROXY"] ?? "")).toEqual({
      host: "macbook",
      launchId: "env-launch-1",
      hcTerminal: "t4a",
      agentKey: null,
      v1Payload: "v1.lid=env-launch-1.tid=t4a.cli=claude",
    });

    out.length = 0;
    await handleLlmCommand(
      "proxy",
      [
        "env",
        "claude",
        "--format",
        "json",
        "--launch-id",
        "flag-launch-2",
        "--terminal-id",
        "t9b",
        "--agent-key",
        "claude-code:sess-9",
      ],
      deps,
    );
    const fromFlags = z
      .record(z.string(), z.string())
      .parse(JSON.parse(out.join("\n")));
    expect(parseProxyUrlLikeGateway(fromFlags["HTTPS_PROXY"] ?? "")).toEqual({
      host: "macbook",
      launchId: "flag-launch-2",
      hcTerminal: "t9b",
      agentKey: "claude-code:sess-9",
      v1Payload:
        "v1.lid=flag-launch-2.tid=t9b.ak=claude-code:sess-9.cli=claude",
    });
  });
});

function parseJsonRequestBody(body: RequestInit["body"] | undefined): unknown {
  if (typeof body !== "string") {
    throw new TypeError("Expected string JSON request body");
  }
  return JSON.parse(body);
}

describe("fleet parity heartbeat", () => {
  it("strips agent-bin shims from PATH and normalizes agent alias to grok when detecting CLIs", () => {
    const posixPaths = resolveGatewayProxyPaths({
      homeDir: "/Users/alice",
      platform: "darwin",
    });
    expect(
      stripAgentBinFromPath(
        "/Users/alice/.local/share/agent-bin:/Users/alice/.local/bin:/opt/homebrew/bin",
        posixPaths,
        "darwin",
      ),
    ).toBe("/Users/alice/.local/bin:/opt/homebrew/bin");

    const winPaths = resolveGatewayProxyPaths({
      homeDir: String.raw`C:\Users\Jerred`,
      platform: "win32",
    });
    expect(
      stripAgentBinFromPath(
        String.raw`c:\users\jerred\.local\share\agent-bin\;C:\Users\Jerred\.local\bin;C:\Windows`,
        winPaths,
        "win32",
      ),
    ).toBe(String.raw`C:\Users\Jerred\.local\bin;C:\Windows`);

    const seenPaths: string[] = [];
    const detected = detectInstalledClis({
      platform: "darwin",
      paths: posixPaths,
      env: {
        HOME: "/Users/alice",
        PATH: "/Users/alice/.local/share/agent-bin:/opt/homebrew/bin",
      },
      whichImpl: (cli, pathEnv) => {
        seenPaths.push(pathEnv);
        return cli === "claude" || cli === "agent" || cli === "ant"
          ? `/opt/homebrew/bin/${cli}`
          : null;
      },
    });
    expect(detected).toEqual(["ant", "claude", "grok"]);
    expect(seenPaths.every((p) => !p.includes("agent-bin"))).toBe(true);
    expect(
      resolveHeartbeatToolkitVersion("0.1.0", {
        commit: "abcdef1234567890",
        inputDigest: "digest",
        builtAt: "2026-12-23T00:00:00Z",
      }),
    ).toBe("0.1.0+abcdef1");
    expect(resolveHeartbeatToolkitVersion("0.1.0", null)).toBe("0.1.0");
  });

  it("posts payload with bearer auth and fails open on missing token, 404, 500, and network errors", async () => {
    const payload = {
      host: "macbook",
      toolkit_version: "0.1.0+abcdef1",
      proxy_enabled: true,
      ca_not_after: "2027-12-23T00:00:00.000Z",
      installed_clis: ["ant", "claude", "grok"],
    };

    const calls: { url: string; init: RequestInit | undefined }[] = [];
    const ok = await sendFleetHeartbeat({
      adminUrl: "https://llm-gateway.tailnet-1a49.ts.net/",
      token: "beat-secret",
      payload,
      fetchImpl: async (url, init) => {
        calls.push({ url, init });
        return Response.json({ ok: true }, { status: 200 });
      },
    });
    expect(ok).toEqual({ sent: true, status: 200 });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(
      "https://llm-gateway.tailnet-1a49.ts.net/internal/v1/fleet/heartbeat",
    );
    expect(calls[0]?.init?.method).toBe("POST");
    expect(calls[0]?.init?.headers).toMatchObject({
      authorization: "Bearer beat-secret",
      "content-type": "application/json",
    });
    expect(parseJsonRequestBody(calls[0]?.init?.body)).toEqual(payload);

    // Missing token skips network entirely.
    let called = false;
    expect(
      await sendFleetHeartbeat({
        adminUrl: "https://llm-gateway.tailnet-1a49.ts.net",
        token: "",
        payload,
        fetchImpl: async () => {
          called = true;
          return new Response("ok", { status: 200 });
        },
      }),
    ).toEqual({ sent: false, reason: "no_token" });
    expect(called).toBe(false);

    // A gateway without the route must never throw.
    expect(
      await sendFleetHeartbeat({
        adminUrl: "https://llm-gateway.tailnet-1a49.ts.net",
        token: "beat-secret",
        payload,
        fetchImpl: async () => new Response("Not Found", { status: 404 }),
      }),
    ).toEqual({ sent: false, status: 404, reason: "http_error" });

    // Network failure must never throw.
    expect(
      await sendFleetHeartbeat({
        adminUrl: "https://llm-gateway.tailnet-1a49.ts.net",
        token: "beat-secret",
        payload,
        fetchImpl: async () => {
          throw new Error("ECONNREFUSED");
        },
      }),
    ).toEqual({ sent: false, reason: "network_error" });
  });
});

describe("sync-ca fleet heartbeat", () => {
  it("emits heartbeat at the end of sync-ca and stays green on 404", async () => {
    const home = await makeTempHome();
    const env = {
      HOME: home,
      USERPROFILE: home,
      PATH: `${home}/.local/share/agent-bin:/usr/local/bin`,
    };
    const paths = resolveGatewayProxyPaths({ env });
    await enableGatewayProxy({ paths });

    const seenHeartbeats: unknown[] = [];
    const out: string[] = [];
    await handleLlmCommand("proxy", ["sync-ca", "--json"], {
      paths,
      env,
      callerHost: "macbook",
      platform: "linux",
      heartbeatToken: "tok-123",
      readFileText: async () => SAMPLE_ROOT_PEM,
      whichImpl: (cli) =>
        cli === "claude" || cli === "grok" ? `/usr/local/bin/${cli}` : null,
      stdout: (line) => {
        out.push(line);
      },
      fetchImpl: async (url, init) => {
        if (url.endsWith("/ca.pem")) {
          return new Response(SAMPLE_GATEWAY_CA_PEM, { status: 200 });
        }
        if (url.endsWith("/internal/v1/fleet/heartbeat")) {
          seenHeartbeats.push(parseJsonRequestBody(init?.body));
          return new Response("Not Found", { status: 404 });
        }
        return new Response("unexpected", { status: 500 });
      },
    });

    expect(process.exitCode).toBe(0);
    expect(seenHeartbeats).toEqual([
      {
        host: "macbook",
        toolkit_version: expect.stringMatching(/^0\.1\.0/u),
        proxy_enabled: true,
        ca_not_after: null,
        installed_clis: ["claude", "grok"],
      },
    ]);
    const syncOut = z
      .object({ certificateCount: z.number() })
      .parse(JSON.parse(out.join("\n")));
    expect(syncOut.certificateCount).toBe(2);
  });

  it("prints the sync result before a stalled heartbeat and then exits", async () => {
    const home = await makeTempHome();
    const env = { HOME: home, USERPROFILE: home, PATH: "/usr/local/bin" };
    const events: string[] = [];
    await handleLlmCommand("proxy", ["sync-ca"], {
      paths: resolveGatewayProxyPaths({ env }),
      env,
      callerHost: "macbook",
      platform: "linux",
      heartbeatToken: "tok-123",
      heartbeatDeadlineMs: 20,
      exit: (code) => {
        events.push(`exit ${String(code)}`);
      },
      readFileText: async () => SAMPLE_ROOT_PEM,
      whichImpl: () => null,
      stdout: (line) => {
        events.push(line.split(" from ")[0] ?? line);
      },
      fetchImpl: (url) =>
        url.endsWith("/ca.pem")
          ? Promise.resolve(
              new Response(SAMPLE_GATEWAY_CA_PEM, { status: 200 }),
            )
          : Promise.withResolvers<Response>().promise,
    });
    expect(events).toEqual(["Synced gateway CA", "exit 0"]);
  });

  it("keeps sync-ca green when the heartbeat cannot connect", async () => {
    const home = await makeTempHome();
    const env = { HOME: home, USERPROFILE: home, PATH: "/usr/local/bin" };
    const paths = resolveGatewayProxyPaths({ env });
    const out: string[] = [];
    await handleLlmCommand("proxy", ["sync-ca"], {
      paths,
      env,
      callerHost: "macbook",
      platform: "linux",
      heartbeatToken: "tok-123",
      readFileText: async () => SAMPLE_ROOT_PEM,
      whichImpl: () => null,
      stdout: (line) => {
        out.push(line);
      },
      fetchImpl: async (url) => {
        if (url.endsWith("/ca.pem")) {
          return new Response(SAMPLE_GATEWAY_CA_PEM, { status: 200 });
        }
        throw new Error("network down");
      },
    });
    expect(process.exitCode).toBe(0);
    expect(out.join("\n")).toContain("Synced gateway CA");
  });
});
