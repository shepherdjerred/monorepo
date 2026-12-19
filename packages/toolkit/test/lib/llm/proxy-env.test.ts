import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { handleLlmCommand } from "#commands/llm.ts";
import {
  syncGatewayCa,
  validateCertificatePem,
  type ProxyCommandRunner,
} from "#lib/llm/proxy-ca.ts";
import {
  buildGatewayProxyEnv,
  DEFAULT_GATEWAY_ADMIN_URL,
  DEFAULT_GATEWAY_PROXY_URL,
  disableGatewayProxy,
  enableGatewayProxy,
  formatGatewayProxyEnv,
  GATEWAY_NO_PROXY,
  gatewayCallerHost,
  gatewayProxyStatus,
  resolveGatewayProxyPaths,
  withGatewayCallerHost,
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
  process.exitCode = undefined;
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

const TAGGED_PROXY_URL = "http://devbox:x@llm-proxy.tailnet-1a49.ts.net:8080";

describe("gateway caller host", () => {
  it("normalizes the short hostname to a DNS-label-safe tag", () => {
    expect(gatewayCallerHost("desktop")).toBe("desktop");
    expect(gatewayCallerHost("Jerreds-MacBook-Pro.local")).toBe(
      "jerreds-macbook-pro",
    );
    expect(gatewayCallerHost("karpathy.tailnet-1a49.ts.net")).toBe("karpathy");
    expect(gatewayCallerHost("DESKTOP_01 (old)")).toBe("desktop-01-old");
    expect(() => gatewayCallerHost("...")).toThrow("machine id");
  });

  it("tags an untagged proxy URL with a username and placeholder password", () => {
    expect(withGatewayCallerHost(DEFAULT_GATEWAY_PROXY_URL, "devbox")).toBe(
      TAGGED_PROXY_URL,
    );
    expect(withGatewayCallerHost("http://127.0.0.1:9090/", "devbox")).toBe(
      "http://devbox:x@127.0.0.1:9090/",
    );
  });

  it("keeps a proxy URL that already names a caller", () => {
    for (const url of [
      "http://laptop@proxy.internal:8080",
      "http://laptop:secret@proxy.internal:8080",
    ]) {
      expect(withGatewayCallerHost(url, "devbox")).toBe(url);
    }
  });
});

describe("buildGatewayProxyEnv", () => {
  const posixPaths = resolveGatewayProxyPaths({
    homeDir: "/home/dev",
    platform: "linux",
  });

  it("emits proxy and NODE_EXTRA_CA_CERTS for claude", () => {
    expect(DEFAULT_GATEWAY_PROXY_URL).toBe(
      "http://llm-proxy.tailnet-1a49.ts.net:8080",
    );
    expect(
      buildGatewayProxyEnv("claude", {
        paths: posixPaths,
        callerHost: "devbox",
      }),
    ).toEqual({
      HTTPS_PROXY: TAGGED_PROXY_URL,
      https_proxy: TAGGED_PROXY_URL,
      HTTP_PROXY: TAGGED_PROXY_URL,
      http_proxy: TAGGED_PROXY_URL,
      NO_PROXY: GATEWAY_NO_PROXY,
      no_proxy: GATEWAY_NO_PROXY,
      NODE_EXTRA_CA_CERTS: "/home/dev/.toolkit/llm-gateway/ca.pem",
    });
  });

  it("emits CODEX_CA_CERTIFICATE for codex", () => {
    const env = buildGatewayProxyEnv("codex", {
      paths: posixPaths,
      proxyUrl: "http://127.0.0.1:9090",
      callerHost: "devbox",
    });
    expect(env["HTTPS_PROXY"]).toBe("http://devbox:x@127.0.0.1:9090");
    expect(env["CODEX_CA_CERTIFICATE"]).toBe(
      "/home/dev/.toolkit/llm-gateway/ca.pem",
    );
    expect(env["SSL_CERT_FILE"]).toBeUndefined();
  });

  it("emits SSL_CERT_FILE and REQUESTS_CA_BUNDLE for grok, agy, and muse", () => {
    for (const cli of ["grok", "agy", "muse"] as const) {
      const env = buildGatewayProxyEnv(cli, { paths: posixPaths });
      expect(env["SSL_CERT_FILE"]).toBe(
        "/home/dev/.toolkit/llm-gateway/ca-bundle.pem",
      );
      expect(env["REQUESTS_CA_BUNDLE"]).toBe(
        "/home/dev/.toolkit/llm-gateway/ca-bundle.pem",
      );
      expect(env["NO_PROXY"]).toBe(GATEWAY_NO_PROXY);
      expect(env["no_proxy"]).toBe(GATEWAY_NO_PROXY);
    }
  });

  it("emits NODE_EXTRA_CA_CERTS and NODE_USE_ENV_PROXY=1 for kimi and cursor-agent", () => {
    for (const cli of ["kimi", "cursor-agent"] as const) {
      const env = buildGatewayProxyEnv(cli, { paths: posixPaths });
      expect(env["NODE_EXTRA_CA_CERTS"]).toBe(
        "/home/dev/.toolkit/llm-gateway/ca.pem",
      );
      expect(env["NODE_USE_ENV_PROXY"]).toBe("1");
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
      callerHost: "devbox",
    });
    const parsed = z
      .record(z.string(), z.string())
      .parse(JSON.parse(formatGatewayProxyEnv(env, "json")));
    expect(caseVariantKeyPairs(parsed)).toEqual([
      "HTTPS_PROXY/https_proxy",
      "HTTP_PROXY/http_proxy",
      "NO_PROXY/no_proxy",
    ]);
    expect(parsed["https_proxy"]).toBe(TAGGED_PROXY_URL);
    expect(parsed["SSL_CERT_FILE"]).toBe(posixPaths.caBundle);
    expect(parsed["REQUESTS_CA_BUNDLE"]).toBe(posixPaths.caBundle);

    const profile = await Bun.file(WINDOWS_PROFILE_URL).text();
    const start = profile.indexOf("llm proxy env $Name --format json");
    const end = profile.indexOf("$saved = @{}", start);
    expect(start).toBeGreaterThanOrEqual(0);
    expect(end).toBeGreaterThan(start);
    const block = profile
      .slice(start, end)
      .split(/\r?\n/u)
      .filter((line) => !line.trimStart().startsWith("#"))
      .join("\n");
    expect(block).toContain("ConvertFrom-Json -AsHashTable");
    expect(block).not.toMatch(/ConvertFrom-Json(?! -AsHashTable)/u);
  });

  describe.skipIf(process.platform !== "win32")(
    "PowerShell ConvertFrom-Json",
    () => {
      it("rejects those keys unless -AsHashTable is set", async () => {
        const env = buildGatewayProxyEnv("muse", {
          paths: posixPaths,
          callerHost: "devbox",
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
          HTTPS_PROXY: TAGGED_PROXY_URL,
          HTTP_PROXY: TAGGED_PROXY_URL,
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

    const named = await gatewayProxyStatus({
      paths,
      env: {
        ...env,
        LLM_GATEWAY_PROXY_URL: "http://laptop@override.local:8888",
      },
      callerHost: "devbox",
    });
    expect(named.callerHost).toBe("laptop");
  });

  it("drives toolkit llm proxy CLI verbs end-to-end", async () => {
    const home = await makeTempHome();
    const env = { HOME: home, USERPROFILE: home };
    const paths = resolveGatewayProxyPaths({ env });
    const out: string[] = [];
    const err: string[] = [];
    const deps = {
      paths,
      env,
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
    };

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
    expect(grokEnv["SSL_CERT_FILE"]).toBe(paths.caBundle);
    expect(grokEnv["REQUESTS_CA_BUNDLE"]).toBe(paths.caBundle);
    expect(grokEnv["NO_PROXY"]).toBe(GATEWAY_NO_PROXY);
    const grokProxy = new URL(z.string().parse(grokEnv["HTTPS_PROXY"]));
    expect(grokProxy.username).toBe(gatewayCallerHost());
    expect(grokProxy.host).toBe("llm-proxy.tailnet-1a49.ts.net:8080");

    out.length = 0;
    await handleLlmCommand("proxy", ["status", "--json"], deps);
    const statusJson = z
      .object({
        enabled: z.boolean(),
        proxyUrl: z.string(),
        callerHost: z.string(),
        ca: z.object({ certExists: z.boolean(), bundleExists: z.boolean() }),
      })
      .parse(JSON.parse(out.join("\n")));
    expect(statusJson.enabled).toBe(true);
    expect(statusJson.proxyUrl).toBe(DEFAULT_GATEWAY_PROXY_URL);
    expect(statusJson.callerHost).toBe(gatewayCallerHost());
    expect(statusJson.ca.certExists).toBe(true);
    expect(statusJson.ca.bundleExists).toBe(true);

    out.length = 0;
    await handleLlmCommand("proxy", ["disable"], deps);
    expect(out.join("\n")).toContain("Disabled LLM gateway proxy");
  });
});
