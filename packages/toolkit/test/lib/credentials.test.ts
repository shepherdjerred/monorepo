import { afterEach, describe, expect, test, vi } from "vitest";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  optionalCredentialsFor,
  requiredCredentialsFor,
} from "#lib/credential-commands.ts";
import { createCredentialCache } from "#lib/credential-cache.ts";
import { GUI_DELEGATED_ENVIRONMENT } from "#lib/credential-gui-bridge.ts";
import {
  resolveCredentialValues,
  resolveCredentials,
} from "#lib/credentials.ts";
import type { CredentialRun } from "#lib/credential-gui-bridge.ts";
import { CREDENTIAL_REGISTRY } from "#lib/credential-registry.ts";
import { defaultToolkitConfigPath } from "#lib/toolkit-config.ts";

type RunFn = CredentialRun;

const MANAGED_VARS = [
  "GRAFANA_API_KEY",
  "AGENTS_DEVICE_TOKEN",
  "CF_API_TOKEN",
  "ARGOCD_AUTH_TOKEN",
  "DISCORD_USER_TOKEN",
  "DISCORD_BOT_TOKEN",
  "WOODPECKER_TOKEN",
  "TEMPORAL_API_KEY",
  "OP_SERVICE_ACCOUNT_TOKEN",
] as const;

const directories: string[] = [];
const stderrLines: string[] = [];
let restoreError: { mockRestore: () => void } | null = null;

function savedEnvironment(): Map<string, string | undefined> {
  const saved = new Map<string, string | undefined>();
  for (const name of MANAGED_VARS) {
    saved.set(name, Bun.env[name]);
  }
  return saved;
}

function restoreEnvironment(saved: Map<string, string | undefined>): void {
  for (const name of MANAGED_VARS) {
    const value = saved.get(name);
    if (value === undefined) {
      Reflect.deleteProperty(Bun.env, name);
    } else {
      Bun.env[name] = value;
    }
  }
}

async function configPath(contents: string | null): Promise<string> {
  const directory = await mkdtemp(path.join(os.tmpdir(), "toolkit-creds-"));
  directories.push(directory);
  const file = path.join(directory, "config.toml");
  if (contents !== null) {
    await writeFile(file, contents);
  }
  return file;
}

function stubRun(
  handler: (argv: string[]) => { exit: number; stdout: string; stderr: string },
  calls: string[][],
): RunFn {
  return (argv) => {
    calls.push(argv);
    return Promise.resolve(handler(argv));
  };
}

afterEach(async () => {
  restoreError?.mockRestore();
  restoreError = null;
  stderrLines.length = 0;
  await Promise.all(
    directories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

async function withIsolatedEnv(fn: () => Promise<void>): Promise<void> {
  const saved = savedEnvironment();
  try {
    for (const name of MANAGED_VARS) {
      Reflect.deleteProperty(Bun.env, name);
    }
    restoreError = vi
      .spyOn(console, "error")
      .mockImplementation((...args: unknown[]) => {
        stderrLines.push(args.map(String).join(" "));
      });
    await fn();
  } finally {
    restoreEnvironment(saved);
  }
}

describe("credential resolver precedence", () => {
  test("ambient env wins silently without touching backends", async () => {
    await withIsolatedEnv(async () => {
      Bun.env["GRAFANA_API_KEY"] = "env-wins-value";
      const calls: string[][] = [];
      const run = stubRun(() => {
        throw new Error("backend must not run when env is set");
      }, calls);
      const missing = await configPath(null);
      await resolveCredentials(["GRAFANA_API_KEY"], {
        run,
        configPath: `${missing}.absent`,
      });
      expect(Bun.env["GRAFANA_API_KEY"]).toBe("env-wins-value");
      expect(calls).toEqual([]);
      expect(stderrLines).toEqual([]);
    });
  });

  test("config keychain override beats the registry source", async () => {
    await withIsolatedEnv(async () => {
      const file = await configPath(
        '[credentials]\nWOODPECKER_TOKEN = "keychain:custom-service"\n',
      );
      const calls: string[][] = [];
      const run = stubRun((argv) => {
        expect(argv.slice(0, 2)).toEqual(["security", "find-generic-password"]);
        expect(argv).toContain("custom-service");
        expect(argv).not.toContain("monorepo-workstation-woodpecker-token");
        return { exit: 0, stdout: "config-keychain-secret\n", stderr: "" };
      }, calls);
      await resolveCredentials(["WOODPECKER_TOKEN"], {
        run,
        configPath: file,
      });
      expect(Bun.env["WOODPECKER_TOKEN"]).toBe("config-keychain-secret");
      expect(calls).toHaveLength(1);
      expect(stderrLines).toContain("toolkit: WOODPECKER_TOKEN via config");
      expect(stderrLines.join("\n")).not.toContain("config-keychain-secret");
    });
  });

  test("config op override uses the custom ref with ambient SA token", async () => {
    await withIsolatedEnv(async () => {
      Bun.env["OP_SERVICE_ACCOUNT_TOKEN"] = "ambient-sa-token";
      const file = await configPath(
        '[credentials]\nCF_API_TOKEN = "op://Custom/Item/field"\n',
      );
      const calls: string[][] = [];
      const run = stubRun((argv) => {
        expect(argv).toEqual(["op", "read", "op://Custom/Item/field"]);
        return { exit: 0, stdout: "config-sa-secret", stderr: "" };
      }, calls);
      await resolveCredentials(["CF_API_TOKEN"], {
        run,
        configPath: file,
      });
      expect(Bun.env["CF_API_TOKEN"]).toBe("config-sa-secret");
      expect(calls).toHaveLength(1);
      expect(stderrLines).toContain("toolkit: CF_API_TOKEN via config");
    });
  });

  test("missing everywhere names the var and enrollment without leaking", async () => {
    await withIsolatedEnv(async () => {
      Bun.env["GRAFANA_API_KEY"] = "decoy-must-never-print";
      const missing = await configPath(null);
      const calls: string[][] = [];
      const run = stubRun(
        () => ({ exit: 1, stdout: "", stderr: "not found" }),
        calls,
      );
      await expect(
        resolveCredentials(["DISCORD_BOT_TOKEN"], {
          run,
          configPath: `${missing}.absent`,
        }),
      ).rejects.toThrow(
        /DISCORD_BOT_TOKEN.*Discord bot token.*enroll-workstation-secret.*monorepo-workstation-discord-bot-token/,
      );
      expect(Bun.env["DISCORD_BOT_TOKEN"]).toBeUndefined();
      expect(stderrLines.join("\n")).not.toContain("decoy-must-never-print");
    });
  });

  test("each var resolves once per process", async () => {
    await withIsolatedEnv(async () => {
      Bun.env["OP_SERVICE_ACCOUNT_TOKEN"] = "ambient-sa-token";
      const missing = await configPath(null);
      const calls: string[][] = [];
      const run = stubRun((argv) => {
        expect(argv[0]).toBe("op");
        return { exit: 0, stdout: "memo-secret", stderr: "" };
      }, calls);
      const deps = { run, configPath: `${missing}.absent` };
      await resolveCredentials(["AGENTS_DEVICE_TOKEN"], deps);
      await resolveCredentials(["AGENTS_DEVICE_TOKEN"], deps);
      expect(calls).toHaveLength(1);
      expect(Bun.env["AGENTS_DEVICE_TOKEN"]).toBe("memo-secret");
    });
  });
});

describe("credential resolver backends", () => {
  test("registry keychain backend trims and injects", async () => {
    await withIsolatedEnv(async () => {
      const missing = await configPath(null);
      const calls: string[][] = [];
      const run = stubRun((argv) => {
        expect(argv[0]).toBe("security");
        expect(argv).toContain("monorepo-workstation-discord-bot-token");
        return { exit: 0, stdout: "  test-discord-secret\n", stderr: "" };
      }, calls);
      await resolveCredentials(["DISCORD_BOT_TOKEN"], {
        run,
        configPath: `${missing}.absent`,
      });
      expect(Bun.env["DISCORD_BOT_TOKEN"]).toBe("test-discord-secret");
      expect(calls).toHaveLength(1);
      expect(stderrLines).toContain("toolkit: DISCORD_BOT_TOKEN via keychain");
      expect(stderrLines.join("\n")).not.toContain("test-discord-secret");
    });
  });

  test("registry service-account backend reads via op", async () => {
    await withIsolatedEnv(async () => {
      Bun.env["OP_SERVICE_ACCOUNT_TOKEN"] = "ambient-sa-token";
      const missing = await configPath(null);
      const calls: string[][] = [];
      const run = stubRun((argv) => {
        expect(argv).toEqual([
          "op",
          "read",
          CREDENTIAL_REGISTRY["ARGOCD_AUTH_TOKEN"]?.source.kind === "op"
            ? CREDENTIAL_REGISTRY["ARGOCD_AUTH_TOKEN"].source.ref
            : "",
        ]);
        return { exit: 0, stdout: "test-argocd-secret\n", stderr: "" };
      }, calls);
      await resolveCredentials(["ARGOCD_AUTH_TOKEN"], {
        run,
        configPath: `${missing}.absent`,
      });
      expect(Bun.env["ARGOCD_AUTH_TOKEN"]).toBe("test-argocd-secret");
      expect(calls).toHaveLength(1);
      expect(stderrLines).toContain(
        "toolkit: ARGOCD_AUTH_TOKEN via service-account",
      );
      expect(stderrLines.join("\n")).not.toContain("test-argocd-secret");
    });
  });

  test("default runner shells to a fake-PATH security shim", async () => {
    if (process.platform !== "darwin") {
      return;
    }
    await withIsolatedEnv(async () => {
      const originalPath = Bun.env["PATH"];
      try {
        const directory = await mkdtemp(
          path.join(os.tmpdir(), "toolkit-creds-shim-"),
        );
        directories.push(directory);
        const shim = path.join(directory, "security");
        await Bun.write(
          shim,
          '#!/bin/sh\ncase "$*" in *"monorepo-workstation-discord-user-token"*) printf "shim-secret\\n"; exit 0;; esac\nexit 1\n',
        );
        await chmod(shim, 0o755);
        Bun.env["PATH"] = `${directory}:${originalPath ?? "/usr/bin:/bin"}`;
        const missing = await configPath(null);
        // No run stub: the default Bun.spawn runner must find the shim on PATH.
        await resolveCredentials(["DISCORD_USER_TOKEN"], {
          configPath: `${missing}.absent`,
        });
        expect(Bun.env["DISCORD_USER_TOKEN"]).toBe("shim-secret");
        expect(stderrLines).toContain(
          "toolkit: DISCORD_USER_TOKEN via keychain",
        );
      } finally {
        if (originalPath === undefined) {
          Reflect.deleteProperty(Bun.env, "PATH");
        } else {
          Bun.env["PATH"] = originalPath;
        }
      }
    });
  });

  test("delivery resolves its provisioned admin credential through the broker", () => {
    const vaultRef = "op://v64ocnykdqju4ui6j6pua56xw4";
    const itemTitle = "delivery-service-credentials";
    const flagsItemTitle = "flags-auth";
    expect(CREDENTIAL_REGISTRY["DELIVERY_EXECUTOR_TOKEN"]).toMatchObject({
      source: {
        kind: "op",
        ref: `${vaultRef}/${itemTitle}/DELIVERY_EXECUTOR_TOKEN`,
      },
    });
    expect(CREDENTIAL_REGISTRY["DELIVERY_EXECUTOR_TOKEN"]?.source).not.toEqual(
      CREDENTIAL_REGISTRY["DELIVERY_API_TOKEN"]?.source,
    );
    expect(CREDENTIAL_REGISTRY["DELIVERY_ATTEST_TOKEN"]?.source).toEqual({
      kind: "op",
      ref: `${vaultRef}/${itemTitle}/DELIVERY_ATTEST_TOKEN`,
    });
    expect(CREDENTIAL_REGISTRY["DELIVERY_API_TOKEN"]).toEqual({
      description:
        "Delivery machine API token (cannot approve production releases)",
      source: {
        kind: "op",
        ref: `${vaultRef}/${itemTitle}/DELIVERY_ADMIN_TOKEN`,
      },
    });
    expect(CREDENTIAL_REGISTRY["FLAGS_MACHINE_TOKEN"]).toEqual({
      description: "Flags service machine operator token",
      source: {
        kind: "op",
        ref: `${vaultRef}/${flagsItemTitle}/FLAGS_MACHINE_TOKEN`,
      },
    });
  });

  test("woodpecker resolves from the service account, not the keychain", () => {
    // The API token lives as WOODPECKER_API_TOKEN on the Woodpecker Server
    // item, which the homelab service account can read (probed 2026-10-04).
    expect(CREDENTIAL_REGISTRY["WOODPECKER_TOKEN"]).toEqual({
      description: "Woodpecker CI API token",
      source: {
        kind: "op",
        ref: "op://v64ocnykdqju4ui6j6pua56xw4/Woodpecker Server/WOODPECKER_API_TOKEN",
      },
    });
  });

  test("temporal resolves its external API key from the service account", () => {
    expect(CREDENTIAL_REGISTRY["TEMPORAL_API_KEY"]).toEqual({
      description: "Temporal external API key",
      source: {
        kind: "op",
        ref: "op://v64ocnykdqju4ui6j6pua56xw4/temporal-external-auth/api-token",
      },
    });
  });

  test("registers the Kubernetes cluster CA alongside the admin client cert", () => {
    expect(CREDENTIAL_REGISTRY["KUBE_CERTIFICATE_AUTHORITY_DATA"]).toEqual({
      description: "Kubernetes cluster CA certificate (base64 PEM)",
      source: {
        kind: "op",
        ref: "op://yx6je6mgj2oiss6z5bm42h3cxy/qbowip7zr7cggo5p5tam7g6rxe/certificate-authority-data",
      },
    });
  });

  test("registers RIOT_API_KEY pointing to the Scout beta item field", () => {
    expect(CREDENTIAL_REGISTRY["RIOT_API_KEY"]).toEqual({
      description: "Riot Games API key for Scout",
      source: {
        kind: "op",
        ref: "op://v64ocnykdqju4ui6j6pua56xw4/Scout for LoL Beta/RIOT_API_KEY",
      },
    });
  });

  test("registers web insights, Bing, and IndexNow credentials and command mappings", () => {
    const homelabVault = "op://v64ocnykdqju4ui6j6pua56xw4";
    expect(CREDENTIAL_REGISTRY["GSC_SERVICE_ACCOUNT_JSON"]?.source).toEqual({
      kind: "op",
      ref: `${homelabVault}/toolkit-google-web-insights/credentials/GSC_SERVICE_ACCOUNT_JSON`,
    });
    expect(CREDENTIAL_REGISTRY["GOOGLE_WEB_INSIGHTS_API_KEY"]?.source).toEqual({
      kind: "op",
      ref: `${homelabVault}/toolkit-google-web-insights/credentials/GOOGLE_WEB_INSIGHTS_API_KEY`,
    });
    expect(CREDENTIAL_REGISTRY["BING_WEBMASTER_API_KEY"]?.source).toEqual({
      kind: "op",
      ref: `${homelabVault}/toolkit-bing-webmaster/credentials/BING_WEBMASTER_API_KEY`,
    });
    expect(CREDENTIAL_REGISTRY["INDEXNOW_KEY"]?.source).toEqual({
      kind: "op",
      ref: `${homelabVault}/toolkit-bing-webmaster/credentials/INDEXNOW_KEY`,
    });
    expect(requiredCredentialsFor("gsc", "query", {})).toEqual([
      "GSC_SERVICE_ACCOUNT_JSON",
    ]);
    expect(requiredCredentialsFor("edge", "bots", {})).toEqual([
      "CF_API_TOKEN",
    ]);
    expect(requiredCredentialsFor("perf", "psi", {})).toEqual([
      "GOOGLE_WEB_INSIGHTS_API_KEY",
    ]);
    expect(requiredCredentialsFor("perf", "local", {})).toEqual([]);
    expect(requiredCredentialsFor("bing", "queries", {})).toEqual([
      "BING_WEBMASTER_API_KEY",
    ]);
    expect(requiredCredentialsFor("bing", "indexnow", {}, [])).toEqual([
      "INDEXNOW_KEY",
    ]);
    expect(
      requiredCredentialsFor("bing", "indexnow", {}, ["--key", "abc"]),
    ).toEqual([]);
    expect(requiredCredentialsFor("seo", "check", {})).toEqual([]);
  });
});

describe("turbo remote cache credentials", () => {
  test("registers ci-cache bearer token and trusted signature key", () => {
    const homelabVault = "op://v64ocnykdqju4ui6j6pua56xw4";
    const ciCacheItem = "Woodpecker Turbo Cache Credentials";
    const ciCacheSignatureField = "TURBO_REMOTE_CACHE_SIGNATURE_KEY_TRUSTED";
    expect(CREDENTIAL_REGISTRY["TURBO_TOKEN"]?.source).toEqual({
      kind: "op",
      ref: `${homelabVault}/${ciCacheItem}/TURBO_TOKEN`,
    });
    expect(
      CREDENTIAL_REGISTRY["TURBO_REMOTE_CACHE_SIGNATURE_KEY"]?.source,
    ).toEqual({
      kind: "op",
      ref: `${homelabVault}/${ciCacheItem}/${ciCacheSignatureField}`,
    });
  });
});

function mcBuildCredentials(...rest: string[]): readonly string[] {
  return requiredCredentialsFor("mc", rest[0], {}, rest);
}

describe("llm-gateway developer credentials", () => {
  test("pairs the developer virtual key with the gateway URL and machine id", async () => {
    const homelabVault = "op://v64ocnykdqju4ui6j6pua56xw4";
    expect(CREDENTIAL_REGISTRY["LLM_GATEWAY_API_KEY"]?.source).toEqual({
      kind: "op",
      ref: `${homelabVault}/developer-llm-gateway/LLM_GATEWAY_API_KEY`,
    });
    const calls: string[][] = [];
    const values = await resolveCredentialValues(
      ["LLM_GATEWAY_URL", "LLM_GATEWAY_HOST"],
      {
        run: stubRun(() => ({ exit: 1, stdout: "", stderr: "" }), calls),
        configPath: await configPath(null),
      },
    );
    expect(values["LLM_GATEWAY_URL"]).toBe(
      "https://llm-gateway.tailnet-1a49.ts.net",
    );
    expect(values["LLM_GATEWAY_HOST"]).toMatch(/^[a-z0-9][a-z0-9-]*$/u);
    // Locally derived values never touch 1Password or the Keychain.
    expect(calls).toEqual([]);
  });

  test("gives mc build's model-calling verbs gateway access", () => {
    const gateway = [
      "LLM_GATEWAY_URL",
      "LLM_GATEWAY_API_KEY",
      "LLM_GATEWAY_HOST",
    ];
    expect(mcBuildCredentials("build", "judge", "a.png", "b.png")).toEqual(
      gateway,
    );
    expect(mcBuildCredentials("build", "critique", "dir")).toEqual(gateway);
    expect(mcBuildCredentials("build", "candidate", "dir", "knockout")).toEqual(
      gateway,
    );
    expect(
      mcBuildCredentials("build", "critique", "dir", "--scores", "a=1"),
    ).toEqual([]);
    expect(mcBuildCredentials("build", "render", "dir")).toEqual([]);
    expect(mcBuildCredentials("sandbox", "create")).toEqual([]);
  });
});

describe("web insights command credentials", () => {
  test("maps insights and audit commands to their expected credentials", () => {
    expect(requiredCredentialsFor("audit", undefined, {})).toEqual([]);
    expect(requiredCredentialsFor("insights", "report", {})).toEqual([
      "GSC_SERVICE_ACCOUNT_JSON",
      "BING_WEBMASTER_API_KEY",
      "CF_API_TOKEN",
    ]);
  });
});

/**
 * A `security`/`launchctl` stub where every item lookup fails, the keychain
 * search list is `keychain`, and the launchd session is `session`.
 */
function keychainSessionRun(
  keychain: string,
  session: string,
  calls: string[][],
): RunFn {
  return stubRun((argv) => {
    if (argv[0] === "security" && argv[1] === "list-keychains") {
      return { exit: 0, stdout: `    "${keychain}"\n`, stderr: "" };
    }
    return argv[0] === "launchctl"
      ? { exit: 0, stdout: `${session}\n`, stderr: "" }
      : { exit: 44, stdout: "", stderr: "could not be found" };
  }, calls);
}

describe("credential resolver failure reasons", () => {
  test("an op read failure reports 1Password's reason, not enrollment", async () => {
    await withIsolatedEnv(async () => {
      Bun.env["OP_SERVICE_ACCOUNT_TOKEN"] = "ambient-sa-token";
      const missing = await configPath(null);
      const run = stubRun(
        () => ({
          exit: 1,
          stdout: "",
          stderr:
            "[ERROR] 2026/11/07 21:57:43 could not read secret 'op://v/i/f': Too many requests. Your client has been rate-limited.\n",
        }),
        [],
      );
      const failure: unknown = await resolveCredentialValues(
        ["WOODPECKER_TOKEN"],
        { run, configPath: `${missing}.absent` },
      ).then(
        () => null,
        (error: unknown) => error,
      );
      const message = failure instanceof Error ? failure.message : "";
      expect(message).toBe(
        "toolkit: WOODPECKER_TOKEN (Woodpecker CI API token) could not be read from 1Password: could not read secret 'op://v/i/f': Too many requests. Your client has been rate-limited.",
      );
      expect(message).not.toContain("ambient-sa-token");
    });
  });

  test("an empty or silent op read failure with an enrolled service account names the unresolved field, not enrollment", async () => {
    await withIsolatedEnv(async () => {
      Bun.env["OP_SERVICE_ACCOUNT_TOKEN"] = "ambient-sa-token";
      const missing = `${await configPath(null)}.absent`;
      const ref =
        CREDENTIAL_REGISTRY["WOODPECKER_TOKEN"]?.source.kind === "op"
          ? CREDENTIAL_REGISTRY["WOODPECKER_TOKEN"].source.ref
          : "";
      for (const reply of [
        { exit: 0, stdout: "   \n", stderr: "" },
        { exit: 1, stdout: "", stderr: "   \n" },
      ]) {
        const failure: unknown = await resolveCredentialValues(
          ["WOODPECKER_TOKEN"],
          { run: stubRun(() => reply, []), configPath: missing },
        ).then(
          () => null,
          (error: unknown) => error,
        );
        const message = failure instanceof Error ? failure.message : "";
        expect(message).toContain(
          "toolkit: WOODPECKER_TOKEN (Woodpecker CI API token) could not be read from 1Password:",
        );
        expect(message).toContain(ref);
        expect(message).toContain("workstation service account is enrolled");
        expect(message).not.toMatch(/Enroll|enroll-service-account/);
      }
    });
  });
});

describe("credential resolver keychain visibility", () => {
  test("an unreachable login keychain is named instead of enrollment", async () => {
    await withIsolatedEnv(async () => {
      const missing = await configPath(null);
      const calls: string[][] = [];
      const deps = {
        run: keychainSessionRun(
          "/Library/Keychains/System.keychain",
          "Background",
          calls,
        ),
        configPath: `${missing}.absent`,
      };
      for (const name of ["ARGOCD_AUTH_TOKEN", "DISCORD_BOT_TOKEN"]) {
        const failure: unknown = await resolveCredentialValues(
          [name],
          deps,
        ).then(
          () => null,
          (error: unknown) => error,
        );
        expect(failure).toBeInstanceOf(Error);
        const message = failure instanceof Error ? failure.message : "";
        expect(message).toContain(
          "cannot see the login Keychain (launchd session: Background; search list: /Library/Keychains/System.keychain)",
        );
        expect(message).not.toMatch(/Enroll|enroll-/);
      }
      expect(calls.map((argv) => argv[0])).not.toContain("op");
    });
  });

  test("a missing item with the login keychain visible still names enrollment", async () => {
    await withIsolatedEnv(async () => {
      const missing = await configPath(null);
      const calls: string[][] = [];
      await expect(
        resolveCredentialValues(["ARGOCD_AUTH_TOKEN"], {
          run: keychainSessionRun(
            "/Users/someone/Library/Keychains/login.keychain-db",
            "Aqua",
            calls,
          ),
          configPath: `${missing}.absent`,
        }),
      ).rejects.toThrow(
        "no homelab 1Password service account token is available in Keychain. Enroll it with: swift scripts/onepassword/enroll-service-account.swift",
      );
      expect(calls.map((argv) => argv[0])).not.toContain("launchctl");
    });
  });
});

function backgroundGuiDeps(options: {
  readonly serverUp: boolean;
  readonly configPath: string;
  readonly calls: string[][];
}) {
  const refsJson = JSON.stringify(
    ["KUBE_CERTIFICATE_AUTHORITY_DATA", "ARGOCD_AUTH_TOKEN"].map((name) => {
      const source = CREDENTIAL_REGISTRY[name]?.source;
      return { name, ref: source?.kind === "op" ? source.ref : "" };
    }),
  );
  const cache = createCredentialCache({
    ttlSeconds: 3600,
    store: {
      get: () => Promise.resolve(null),
      set: () =>
        Promise.reject(new Error("must not write Keychain in Background")),
      delete: () => Promise.resolve(false),
    },
  });
  const run = stubRun((argv) => {
    if (argv[0] === "/fake/toolkit" && argv[1] === "credentials") {
      return { exit: 0, stdout: refsJson, stderr: "" };
    }
    if (argv[0] === "/fake/herdr-core" && argv[1] === "server") {
      return options.serverUp
        ? { exit: 0, stdout: '{"pid":100}\n', stderr: "" }
        : { exit: 1, stdout: "", stderr: "not running" };
    }
    if (argv[0] === "/fake/herdr-core" && argv[1] === "exec") {
      const requested = argv.at(-1) ?? "";
      return { exit: 0, stdout: `gui-${requested}\n`, stderr: "" };
    }
    if (argv[0] === "security" && argv[1] === "list-keychains") {
      return {
        exit: 0,
        stdout: '    "/Library/Keychains/System.keychain"\n',
        stderr: "",
      };
    }
    return argv[0] === "launchctl"
      ? { exit: 0, stdout: "Background\n", stderr: "" }
      : { exit: 44, stdout: "", stderr: "could not be found" };
  }, options.calls);
  return {
    run,
    configPath: options.configPath,
    cache,
    installedToolkit: "/fake/toolkit",
    herdrCore: "/fake/herdr-core",
  };
}

describe("credential resolver GUI-session delegation", () => {
  test("delegates Background-session reads through a running Herdr core once", async () => {
    await withIsolatedEnv(async () => {
      const calls: string[][] = [];
      const resolved = await resolveCredentialValues(
        [
          "KUBE_CERTIFICATE_AUTHORITY_DATA",
          "ARGOCD_AUTH_TOKEN",
          "DISCORD_BOT_TOKEN",
        ],
        backgroundGuiDeps({
          serverUp: true,
          configPath: defaultToolkitConfigPath(),
          calls,
        }),
      );
      expect(resolved).toEqual({
        KUBE_CERTIFICATE_AUTHORITY_DATA: "gui-KUBE_CERTIFICATE_AUTHORITY_DATA",
        ARGOCD_AUTH_TOKEN: "gui-ARGOCD_AUTH_TOKEN",
        DISCORD_BOT_TOKEN: "gui-DISCORD_BOT_TOKEN",
      });
      expect(
        calls.filter(
          (argv) => argv[0] === "/fake/herdr-core" && argv[1] === "server",
        ),
      ).toHaveLength(1);
      expect(
        calls.filter(
          (argv) => argv[0] === "/fake/herdr-core" && argv[1] === "exec",
        ),
      ).toHaveLength(3);
    });
  });

  test("skips herdr-core exec when the core server is down or already delegated", async () => {
    await withIsolatedEnv(async () => {
      const missing = `${await configPath(null)}.absent`;
      const calls: string[][] = [];
      await expect(
        resolveCredentialValues(
          ["ARGOCD_AUTH_TOKEN"],
          backgroundGuiDeps({ serverUp: false, configPath: missing, calls }),
        ),
      ).rejects.toThrow("cannot see the login Keychain");
      expect(
        calls.some(
          (argv) => argv[0] === "/fake/herdr-core" && argv[1] === "exec",
        ),
      ).toBe(false);

      const savedGuiFlag = Bun.env[GUI_DELEGATED_ENVIRONMENT];
      Bun.env[GUI_DELEGATED_ENVIRONMENT] = "1";
      try {
        calls.length = 0;
        await expect(
          resolveCredentialValues(
            ["ARGOCD_AUTH_TOKEN"],
            backgroundGuiDeps({ serverUp: true, configPath: missing, calls }),
          ),
        ).rejects.toThrow("cannot see the login Keychain");
        expect(calls.some((argv) => argv[0] === "/fake/herdr-core")).toBe(
          false,
        );
      } finally {
        if (savedGuiFlag === undefined) {
          Reflect.deleteProperty(Bun.env, GUI_DELEGATED_ENVIRONMENT);
        } else {
          Bun.env[GUI_DELEGATED_ENVIRONMENT] = savedGuiFlag;
        }
      }
    });
  });
});

describe("command credential mapping", () => {
  test("requiredCredentialsFor maps commands to their vars", () => {
    for (const action of ["wait", "explain", "main", "load"]) {
      expect(requiredCredentialsFor("ci", action)).toEqual([
        "WOODPECKER_TOKEN",
      ]);
    }
    expect(requiredCredentialsFor("woodpecker", undefined)).toEqual([
      "WOODPECKER_TOKEN",
    ]);
    expect(requiredCredentialsFor("pr", "health")).toEqual([
      "WOODPECKER_TOKEN",
    ]);
    expect(requiredCredentialsFor("pr", "land")).toEqual(["WOODPECKER_TOKEN"]);
    for (const subcommand of ["asset", "review", "--help", undefined]) {
      expect(requiredCredentialsFor("pr", subcommand)).toEqual([]);
    }
    expect(requiredCredentialsFor("linear", undefined)).toEqual([]);
    expect(requiredCredentialsFor("discord", "daemon")).toEqual([
      "DISCORD_BOT_TOKEN",
      "DISCORD_USER_TOKEN",
    ]);
    expect(requiredCredentialsFor("discord", "--help", {}, ["--help"])).toEqual(
      [],
    );
    expect(
      requiredCredentialsFor("discord", "daemon", {}, ["daemon", "status"]),
    ).toEqual([]);
    // Local model calls use the gateway key, never a provider key.
    expect(CREDENTIAL_REGISTRY).not.toHaveProperty("OPENAI_API_KEY");
    for (const command of ["grafana", "prom", "loki", "tempo"]) {
      expect(requiredCredentialsFor(command, "x")).toEqual(["GRAFANA_API_KEY"]);
    }
    expect(requiredCredentialsFor("cf", undefined)).toEqual(["CF_API_TOKEN"]);
    expect(requiredCredentialsFor("argocd", "app")).toEqual([
      "ARGOCD_AUTH_TOKEN",
    ]);
    expect(requiredCredentialsFor("temporal", "workflow", {})).toEqual([
      "TEMPORAL_API_KEY",
    ]);
    expect(
      requiredCredentialsFor("temporal", "workflow", {
        TEMPORAL_ADDRESS: "temporal-temporal-server-service:7233",
      }),
    ).toEqual([]);
    expect(
      requiredCredentialsFor(
        "temporal",
        "workflow",
        { TEMPORAL_ADDRESS: "temporal-temporal-server-service:7233" },
        ["workflow", "list", "--address", "temporal.tailnet-1a49.ts.net:443"],
      ),
    ).toEqual(["TEMPORAL_API_KEY"]);
    expect(
      requiredCredentialsFor(
        "temporal",
        "workflow",
        { TEMPORAL_ADDRESS: "temporal.tailnet-1a49.ts.net:443" },
        ["--address=temporal-temporal-server-service:7233", "workflow", "list"],
      ),
    ).toEqual([]);
    expect(
      requiredCredentialsFor(
        "temporal",
        "workflow",
        { TEMPORAL_ADDRESS: "temporal-temporal-server-service:7233" },
        [
          "--address=temporal-temporal-server-service:7233",
          "--address=external.example:443",
          "workflow",
          "list",
        ],
      ),
    ).toEqual(["TEMPORAL_API_KEY"]);
    expect(
      requiredCredentialsFor(
        "temporal",
        "workflow",
        { TEMPORAL_ADDRESS: "temporal-temporal-server-service:7233" },
        ["workflow", "list", "--", "--address", "external.example:443"],
      ),
    ).toEqual([]);
    for (const command of ["gh", "ops", "history", "nope"]) {
      expect(requiredCredentialsFor(command, undefined)).toEqual([]);
    }
  });

  test("rejects plaintext transport before resolving an external Temporal API key", () => {
    expect(() =>
      requiredCredentialsFor(
        "temporal",
        "workflow",
        { TEMPORAL_ADDRESS: "external.example:443" },
        ["workflow", "list", "--tls=false"],
      ),
    ).toThrow("toolkit: refusing to resolve TEMPORAL_API_KEY with --tls=false");
    expect(
      requiredCredentialsFor(
        "temporal",
        "workflow",
        { TEMPORAL_ADDRESS: "temporal-temporal-server-service:7233" },
        ["workflow", "list", "--tls=false"],
      ),
    ).toEqual([]);
    expect(
      requiredCredentialsFor(
        "temporal",
        "workflow",
        { TEMPORAL_ADDRESS: "external.example:443" },
        ["workflow", "execute", "--", "--tls=false"],
      ),
    ).toEqual(["TEMPORAL_API_KEY"]);
  });

  test("maps browser fleet heartbeat token as optional, never required", () => {
    for (const subcommand of ["doctor", "open", "daemon", "reports"]) {
      expect(requiredCredentialsFor("browser", subcommand)).toEqual([]);
    }
    expect(optionalCredentialsFor("browser", "doctor", ["doctor"])).toEqual([
      "BROWSER_DEVICE_TOKEN",
    ]);
    expect(optionalCredentialsFor("browser", "open", ["open"])).toEqual([
      "BROWSER_DEVICE_TOKEN",
    ]);
    expect(
      optionalCredentialsFor("browser", "daemon", ["daemon", "start"]),
    ).toEqual(["BROWSER_DEVICE_TOKEN"]);
    expect(
      optionalCredentialsFor("browser", "reports", ["reports", "--local"]),
    ).toEqual(["BROWSER_DEVICE_TOKEN"]);
    for (const [subcommand, args] of [
      ["--help", ["--help"]],
      ["diff", ["diff"]],
      ["setup", ["setup"]],
      ["upgrade", ["upgrade"]],
      ["daemon", ["daemon", "stop"]],
      ["reports", ["reports", "list"]],
    ] as const) {
      expect(optionalCredentialsFor("browser", subcommand, args)).toEqual([]);
    }
    expect(optionalCredentialsFor("ci", "wait", ["wait"])).toEqual([]);
  });
});
