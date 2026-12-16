import { access, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { describe, expect, test } from "vitest";
import {
  ascApiKeyCredentialsFromEnv,
  ascDeveloperIdCheckCommand,
  ascNotarizationPackageCommand,
  ascNotarizationStapleCommand,
  ascNotarizationSubmitCommand,
  ascNotarizationValidateCommand,
  ascSigningKeychainDeleteCommand,
  ascSigningKeychainInstallCommand,
  ascValidateCommand,
  ascWebAgreementsStatusCommand,
  notarizeWithAsc,
  redactSecrets,
  validateReleaseReadiness,
  withAscApiKeyEnv,
  withOnePasswordSigningIdentity,
  type AscApiKeyCredentials,
} from "@shepherdjerred/native-release/asc";
import type {
  CommandOptions,
  CommandResult,
  ProcessRunner,
} from "@shepherdjerred/native-release/runner";

const FAKE_KEY_BODY = "fake-test-key-body-not-a-secret";
const FAKE_PEM = [
  "-----BEGIN PRIVATE KEY-----",
  FAKE_KEY_BODY,
  "-----END PRIVATE KEY-----",
  "",
].join("\n");

const FAKE_CREDS: AscApiKeyCredentials = {
  keyId: "KEY1234567",
  issuerId: "11111111-2222-3333-4444-555555555555",
  privateKey: FAKE_PEM,
};

type RecordedCall = {
  readonly command: readonly string[];
  readonly options: CommandOptions | undefined;
};

function makeRunner(
  handler: (
    command: readonly string[],
    options: CommandOptions | undefined,
  ) => Partial<CommandResult> | Promise<Partial<CommandResult>>,
): { readonly runner: ProcessRunner; readonly calls: RecordedCall[] } {
  const calls: RecordedCall[] = [];
  const runner: ProcessRunner = async (command, options) => {
    calls.push({ command: [...command], options });
    const reply = await handler(command, options);
    return {
      exitCode: reply.exitCode ?? 0,
      stdout: reply.stdout ?? "",
      stderr: reply.stderr ?? "",
    };
  };
  return { runner, calls };
}

async function pathExists(filePath: string): Promise<boolean> {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

describe("redactSecrets & ascApiKeyCredentialsFromEnv", () => {
  test("redacts full PEM and inner body lines without mangling ordinary text", () => {
    const raw = `error while using ${FAKE_PEM} and fragment ${FAKE_KEY_BODY} on host`;
    const redacted = redactSecrets(raw, [FAKE_PEM]);
    expect(redacted).not.toContain(FAKE_KEY_BODY);
    expect(redacted).toContain("[REDACTED]");
    expect(redacted).toContain("on host");
  });

  test("reads credentials from env and reports missing names without values", () => {
    expect(
      ascApiKeyCredentialsFromEnv({
        ASC_KEY_ID: " KEY1 ",
        ASC_ISSUER_ID: " ISSUER1 ",
        ASC_PRIVATE_KEY: FAKE_PEM,
      }),
    ).toEqual({
      keyId: "KEY1",
      issuerId: "ISSUER1",
      privateKey: FAKE_PEM,
    });

    expect(() =>
      ascApiKeyCredentialsFromEnv({
        ASC_KEY_ID: "KEY1",
        ASC_PRIVATE_KEY: FAKE_PEM,
      }),
    ).toThrow(/ASC_ISSUER_ID/);
  });
});

describe("pure asc command builders", () => {
  test("build exact asc 7.18.3 notarization, keychain, and readiness commands", () => {
    expect(ascNotarizationPackageCommand("/a/App.app", "/tmp/App.zip")).toEqual(
      [
        "asc",
        "notarization",
        "package",
        "--file",
        "/a/App.app",
        "--output-path",
        "/tmp/App.zip",
        "--output",
        "json",
      ],
    );
    expect(
      ascNotarizationSubmitCommand("/tmp/App.zip", {
        pollInterval: "10s",
        timeout: "20m",
      }),
    ).toEqual([
      "asc",
      "notarization",
      "submit",
      "--file",
      "/tmp/App.zip",
      "--wait",
      "--poll-interval",
      "10s",
      "--timeout",
      "20m",
      "--output",
      "json",
    ]);
    expect(ascNotarizationStapleCommand("/a/App.app")).toEqual([
      "asc",
      "notarization",
      "staple",
      "--file",
      "/a/App.app",
      "--confirm",
      "--output",
      "json",
    ]);
    expect(ascNotarizationValidateCommand("/a/App.app")).toEqual([
      "asc",
      "notarization",
      "validate",
      "--file",
      "/a/App.app",
      "--output",
      "json",
    ]);
    expect(
      ascSigningKeychainInstallCommand({
        identityPath: "/tmp/id.p12",
        identityPasswordFile: "/tmp/id.pw",
        keychainPath: "/tmp/kc.keychain-db",
        keychainPasswordFile: "/tmp/kc.pw",
        expectedCertificateSha256: "deadbeef",
      }),
    ).toEqual([
      "asc",
      "signing",
      "keychain",
      "install",
      "--identity",
      "/tmp/id.p12",
      "--identity-password-file",
      "/tmp/id.pw",
      "--keychain",
      "/tmp/kc.keychain-db",
      "--keychain-password-file",
      "/tmp/kc.pw",
      "--add-apple-intermediates",
      "--add-to-search-list",
      "--expected-certificate-sha256",
      "deadbeef",
      "--confirm",
    ]);
    expect(ascSigningKeychainDeleteCommand("/tmp/kc.keychain-db")).toEqual([
      "asc",
      "signing",
      "keychain",
      "delete",
      "--keychain",
      "/tmp/kc.keychain-db",
      "--confirm",
    ]);
    expect(ascDeveloperIdCheckCommand()).toEqual([
      "asc",
      "certificates",
      "developer-id-check",
      "--strict",
      "--output",
      "json",
    ]);
    expect(
      ascValidateCommand({
        appId: "6761585663",
        version: "1.2.3",
        platform: "MAC_OS",
      }),
    ).toEqual([
      "asc",
      "validate",
      "--app",
      "6761585663",
      "--version",
      "1.2.3",
      "--platform",
      "MAC_OS",
      "--strict",
      "--output",
      "json",
    ]);
    expect(ascWebAgreementsStatusCommand("apple@example.com")).toEqual([
      "asc",
      "web",
      "agreements",
      "status",
      "--apple-id",
      "apple@example.com",
      "--output",
      "json",
    ]);
  });
});

describe("withAscApiKeyEnv", () => {
  test("stages 0600 private key file, sets ASC env vars, and removes temp dir afterwards", async () => {
    let stagedKeyPath = "";
    const result = await withAscApiKeyEnv(
      FAKE_CREDS,
      async (env) => {
        expect(env["ASC_KEY_ID"]).toBe(FAKE_CREDS.keyId);
        expect(env["ASC_ISSUER_ID"]).toBe(FAKE_CREDS.issuerId);
        expect(env["ASC_BYPASS_KEYCHAIN"]).toBe("1");
        expect(env["ASC_STRICT_AUTH"]).toBe("1");
        expect(env["ASC_NO_PROMPT"]).toBe("1");
        expect(env["ASC_PRIVATE_KEY"]).toBeUndefined();
        expect(env["PATH"]).toBe("/usr/bin");

        stagedKeyPath = env["ASC_PRIVATE_KEY_PATH"] ?? "";
        expect(stagedKeyPath).toMatch(/AuthKey\.p8$/u);
        expect(await readFile(stagedKeyPath, "utf8")).toBe(FAKE_PEM);

        const fileStat = await stat(stagedKeyPath);
        const dirStat = await stat(path.dirname(stagedKeyPath));
        expect(fileStat.mode & 0o777).toBe(0o600);
        expect(dirStat.mode & 0o777).toBe(0o700);
        return "ok";
      },
      {
        baseEnv: {
          PATH: "/usr/bin",
          ASC_PRIVATE_KEY: "should-be-removed",
        },
      },
    );

    expect(result).toBe("ok");
    expect(await pathExists(stagedKeyPath)).toBe(false);
    expect(await pathExists(path.dirname(stagedKeyPath))).toBe(false);
  });

  test(
    String.raw`normalizes literal \n PEM escapes, cleans up on error, and redacts leaked secrets`,
    async () => {
      let stagedKeyPath = "";
      const escapedPem = FAKE_PEM.replaceAll("\n", String.raw`\n`);
      const caught = await withAscApiKeyEnv(
        { ...FAKE_CREDS, privateKey: escapedPem },
        async (env) => {
          stagedKeyPath = env["ASC_PRIVATE_KEY_PATH"] ?? "";
          expect(await readFile(stagedKeyPath, "utf8")).toBe(FAKE_PEM);
          throw new Error(`boom: leaked ${FAKE_PEM} and ${FAKE_KEY_BODY}`);
        },
      ).catch((error: unknown) => error);

      expect(caught).toBeInstanceOf(Error);
      if (caught instanceof Error) {
        expect(caught.message).not.toContain(FAKE_KEY_BODY);
        expect(caught.message).toContain("[REDACTED]");
      }
      expect(await pathExists(stagedKeyPath)).toBe(false);
      expect(await pathExists(path.dirname(stagedKeyPath))).toBe(false);
    },
  );

  test("rejects empty credential fields", async () => {
    await expect(
      withAscApiKeyEnv({ ...FAKE_CREDS, keyId: "  " }, async () => "no"),
    ).rejects.toThrow("ASC_KEY_ID");
    await expect(
      withAscApiKeyEnv({ ...FAKE_CREDS, issuerId: "" }, async () => "no"),
    ).rejects.toThrow("ASC_ISSUER_ID");
    await expect(
      withAscApiKeyEnv({ ...FAKE_CREDS, privateKey: " \n " }, async () => "no"),
    ).rejects.toThrow("ASC_PRIVATE_KEY");
  });
});

describe("notarizeWithAsc", () => {
  test("packages .app, submits with .p8 env, staples, validates, and cleans up temp zip & key", async () => {
    let observedZipPath = "";
    let observedKeyPath = "";

    const { runner, calls } = makeRunner(async (command, options) => {
      const sub = command[2];
      if (sub === "package") {
        const outIdx = command.indexOf("--output-path");
        observedZipPath = command[outIdx + 1] ?? "";
        expect(await pathExists(path.dirname(observedZipPath))).toBe(true);
        return { stdout: JSON.stringify({ outputPath: observedZipPath }) };
      }
      if (sub === "submit") {
        observedKeyPath = options?.env?.["ASC_PRIVATE_KEY_PATH"] ?? "";
        expect(await pathExists(observedKeyPath)).toBe(true);
        expect(options?.env?.["ASC_BYPASS_KEYCHAIN"]).toBe("1");
        expect(options?.env?.["ASC_STRICT_AUTH"]).toBe("1");
        expect(options?.env?.["ASC_NO_PROMPT"]).toBe("1");
        return {
          stdout: JSON.stringify({
            id: "sub-1234",
            status: "Accepted",
          }),
        };
      }
      return { stdout: JSON.stringify({ ok: true }) };
    });

    const result = await notarizeWithAsc({
      file: "/dist/Machine Vitals.app",
      credentials: FAKE_CREDS,
      runner,
      cwd: "/dist",
    });

    expect(result).toEqual({
      file: "/dist/Machine Vitals.app",
      packagedZip: true,
      stapled: true,
      submissionId: "sub-1234",
      status: "Accepted",
      rawSubmission: { id: "sub-1234", status: "Accepted" },
    });
    expect(calls.map((c) => c.command.slice(0, 3))).toEqual([
      ["asc", "notarization", "package"],
      ["asc", "notarization", "submit"],
      ["asc", "notarization", "staple"],
      ["asc", "notarization", "validate"],
    ]);
    expect(calls[1]?.command).toContain(observedZipPath);
    expect(calls[2]?.command).toContain("/dist/Machine Vitals.app");
    expect(calls[2]?.command).toContain("--confirm");
    expect(calls[3]?.command).toContain("/dist/Machine Vitals.app");

    expect(await pathExists(path.dirname(observedZipPath))).toBe(false);
    expect(await pathExists(path.dirname(observedKeyPath))).toBe(false);
  });

  test("submits .dmg directly and skips stapling .zip by default", async () => {
    const dmgRun = makeRunner(() => ({
      stdout: JSON.stringify({
        data: { id: "sub-dmg", attributes: { status: "Accepted" } },
      }),
    }));
    const dmgResult = await notarizeWithAsc({
      file: "/dist/App.dmg",
      credentials: FAKE_CREDS,
      runner: dmgRun.runner,
    });
    expect(dmgResult.packagedZip).toBe(false);
    expect(dmgResult.stapled).toBe(true);
    expect(dmgResult.submissionId).toBe("sub-dmg");
    expect(dmgRun.calls.map((c) => c.command[2])).toEqual([
      "submit",
      "staple",
      "validate",
    ]);

    const zipRun = makeRunner(() => ({
      stdout: JSON.stringify({ id: "sub-zip", status: "Accepted" }),
    }));
    const zipResult = await notarizeWithAsc({
      file: "/dist/App.zip",
      credentials: FAKE_CREDS,
      runner: zipRun.runner,
    });
    expect(zipResult.packagedZip).toBe(false);
    expect(zipResult.stapled).toBe(false);
    expect(zipRun.calls.map((c) => c.command[2])).toEqual(["submit"]);
  });

  test("cleans up temp zip and redacts secrets when submit fails or is rejected", async () => {
    let observedZipDir = "";
    const failing = makeRunner((command) => {
      if (command[2] === "package") {
        const outIdx = command.indexOf("--output-path");
        observedZipDir = path.dirname(command[outIdx + 1] ?? "");
        return { stdout: "{}" };
      }
      return {
        exitCode: 1,
        stderr: `auth failed with key ${FAKE_KEY_BODY}`,
      };
    });

    const err = await notarizeWithAsc({
      file: "/dist/App.app",
      credentials: FAKE_CREDS,
      runner: failing.runner,
    }).catch((error: unknown) => error);

    expect(err).toBeInstanceOf(Error);
    if (err instanceof Error) {
      expect(err.message).not.toContain(FAKE_KEY_BODY);
      expect(err.message).toContain("[REDACTED]");
    }
    expect(observedZipDir).not.toBe("");
    expect(await pathExists(observedZipDir)).toBe(false);
    expect(failing.calls).toHaveLength(2);

    const rejected = makeRunner((command) =>
      command[2] === "submit"
        ? { stdout: JSON.stringify({ id: "sub-bad", status: "Invalid" }) }
        : { stdout: "{}" },
    );
    await expect(
      notarizeWithAsc({
        file: "/dist/App.dmg",
        credentials: FAKE_CREDS,
        runner: rejected.runner,
      }),
    ).rejects.toThrow(/sub-bad.*Invalid/);
    expect(rejected.calls).toHaveLength(1);
  });
});

describe("withOnePasswordSigningIdentity", () => {
  const FAKE_P12_BYTES = Buffer.from("fake-pkcs12-binary-payload-123456");
  const FAKE_P12_BASE64 = FAKE_P12_BYTES.toString("base64");
  const FAKE_P12_PASSWORD = "super-secret-p12-password-98765";

  test("reads 1Password fields, writes 0600 files, installs ephemeral keychain, and cleans up", async () => {
    let observedKeychainPath = "";
    let observedIdentityPath = "";
    let observedTempDir = "";
    let observedKeychainPassword = "";

    const { runner, calls } = makeRunner(async (command) => {
      if (command[0] === "op" && command[1] === "read") {
        const ref = command.at(-1) ?? "";
        if (ref.endsWith("/p12_base64")) {
          return { stdout: FAKE_P12_BASE64 };
        }
        if (ref.endsWith("/p12_password")) {
          return { stdout: FAKE_P12_PASSWORD };
        }
      }
      if (command[0] === "asc" && command[3] === "install") {
        const idFile = command[command.indexOf("--identity") + 1] ?? "";
        const idPwFile =
          command[command.indexOf("--identity-password-file") + 1] ?? "";
        const kcPwFile =
          command[command.indexOf("--keychain-password-file") + 1] ?? "";

        // Passwords must never appear in CLI arguments.
        expect(command.join(" ")).not.toContain(FAKE_P12_PASSWORD);
        expect(command.join(" ")).not.toContain(FAKE_P12_BASE64);

        // Files must exist with 0600 permissions and exact content.
        expect(await readFile(idFile)).toEqual(FAKE_P12_BYTES);
        expect(await readFile(idPwFile, "utf8")).toBe(FAKE_P12_PASSWORD);
        observedKeychainPassword = await readFile(kcPwFile, "utf8");
        expect(observedKeychainPassword.length).toBeGreaterThanOrEqual(32);

        const idStat = await stat(idFile);
        const idPwStat = await stat(idPwFile);
        const kcPwStat = await stat(kcPwFile);
        expect(idStat.mode & 0o777).toBe(0o600);
        expect(idPwStat.mode & 0o777).toBe(0o600);
        expect(kcPwStat.mode & 0o777).toBe(0o600);
        return { stdout: "{}" };
      }
      return { stdout: "{}" };
    });

    const result = await withOnePasswordSigningIdentity(
      {
        vault: "homelab",
        item: "apple-developer-id-app",
        section: "certificate",
        runner,
      },
      async ({ keychainPath, identityPath }) => {
        observedKeychainPath = keychainPath;
        observedIdentityPath = identityPath;
        observedTempDir = path.dirname(identityPath);
        expect(await pathExists(identityPath)).toBe(true);
        return "signed-ok";
      },
    );

    expect(result).toBe("signed-ok");
    expect(calls.map((c) => c.command.slice(0, 4))).toEqual([
      [
        "op",
        "read",
        "--no-newline",
        "op://homelab/apple-developer-id-app/certificate/p12_base64",
      ],
      [
        "op",
        "read",
        "--no-newline",
        "op://homelab/apple-developer-id-app/certificate/p12_password",
      ],
      ["asc", "signing", "keychain", "install"],
      ["asc", "signing", "keychain", "delete"],
    ]);
    expect(calls[3]?.command).toEqual([
      "asc",
      "signing",
      "keychain",
      "delete",
      "--keychain",
      observedKeychainPath,
      "--confirm",
    ]);
    expect(await pathExists(observedIdentityPath)).toBe(false);
    expect(await pathExists(observedTempDir)).toBe(false);
  });

  test("deletes ephemeral keychain, removes temp dir, and redacts secrets when fn throws", async () => {
    let observedTempDir = "";
    let observedKcPassword = "";
    const { runner, calls } = makeRunner(async (command) => {
      if (command[0] === "op") {
        return {
          stdout: command.at(-1)?.endsWith("/p12_base64")
            ? FAKE_P12_BASE64
            : FAKE_P12_PASSWORD,
        };
      }
      if (command[3] === "install") {
        const kcPwFile =
          command[command.indexOf("--keychain-password-file") + 1] ?? "";
        observedKcPassword = await readFile(kcPwFile, "utf8");
      }
      return { stdout: "{}" };
    });

    const caught = await withOnePasswordSigningIdentity(
      { vault: "homelab", item: "dev-id", runner },
      async ({ identityPath }) => {
        observedTempDir = path.dirname(identityPath);
        throw new Error(
          `codesign failed: ${FAKE_P12_PASSWORD} ${FAKE_P12_BASE64} ${observedKcPassword}`,
        );
      },
    ).catch((error: unknown) => error);

    expect(caught).toBeInstanceOf(Error);
    if (caught instanceof Error) {
      expect(caught.message).not.toContain(FAKE_P12_PASSWORD);
      expect(caught.message).not.toContain(FAKE_P12_BASE64);
      expect(caught.message).not.toContain(observedKcPassword);
      expect(caught.message).toContain("[REDACTED]");
    }
    expect(calls.at(-1)?.command.slice(0, 4)).toEqual([
      "asc",
      "signing",
      "keychain",
      "delete",
    ]);
    expect(await pathExists(observedTempDir)).toBe(false);
  });

  test("does not run keychain delete if install fails, and still removes temp dir", async () => {
    let observedTempDir = "";
    const { runner, calls } = makeRunner((command) => {
      if (command[0] === "op") {
        return {
          stdout: command.at(-1)?.endsWith("/p12_base64")
            ? FAKE_P12_BASE64
            : FAKE_P12_PASSWORD,
        };
      }
      const idFile = command[command.indexOf("--identity") + 1] ?? "";
      observedTempDir = path.dirname(idFile);
      return { exitCode: 1, stderr: `import failed for ${FAKE_P12_PASSWORD}` };
    });

    const err = await withOnePasswordSigningIdentity(
      { vault: "homelab", item: "dev-id", runner },
      async () => "never",
    ).catch((error: unknown) => error);

    expect(err).toBeInstanceOf(Error);
    if (err instanceof Error) {
      expect(err.message).not.toContain(FAKE_P12_PASSWORD);
      expect(err.message).toContain("[REDACTED]");
    }
    expect(calls).toHaveLength(3);
    expect(await pathExists(observedTempDir)).toBe(false);
  });

  test("rejects malformed base64 before creating keychain", async () => {
    const { runner, calls } = makeRunner((command) => ({
      stdout: command.at(-1)?.endsWith("/p12_base64")
        ? "not-valid-base64!!!"
        : FAKE_P12_PASSWORD,
    }));

    await expect(
      withOnePasswordSigningIdentity(
        { vault: "homelab", item: "dev-id", runner },
        async () => "never",
      ),
    ).rejects.toThrow(/valid base64/);
    expect(calls).toHaveLength(2);
  });
});

describe("validateReleaseReadiness", () => {
  test("runs developer-id-check, optional app validate, and optional agreements check", async () => {
    let observedKeyPath = "";
    const { runner, calls } = makeRunner(async (command, options) => {
      if (command[1] === "certificates") {
        observedKeyPath = options?.env?.["ASC_PRIVATE_KEY_PATH"] ?? "";
        expect(await pathExists(observedKeyPath)).toBe(true);
        return {
          stdout: JSON.stringify({ actionRequired: false, certificates: [] }),
        };
      }
      if (command[1] === "validate") {
        return { stdout: JSON.stringify({ summary: { errors: 0 } }) };
      }
      if (command[1] === "web") {
        return {
          stdout: JSON.stringify({ pending: false, pendingAgreementIds: [] }),
        };
      }
      return { stdout: "{}" };
    });

    const summary = await validateReleaseReadiness({
      runner,
      credentials: FAKE_CREDS,
      appId: "6761585663",
      platform: "MAC_OS",
      appleId: "apple@sjer.red",
    });

    expect(summary.ready).toBe(true);
    expect(summary.developerIdCheck.ok).toBe(true);
    expect(summary.developerIdCheck.actionRequired).toBe(false);
    expect(summary.appValidation?.ok).toBe(true);
    expect(summary.appValidation?.appId).toBe("6761585663");
    expect(summary.agreements?.ok).toBe(true);
    expect(summary.agreements?.pending).toBe(false);
    expect(calls.map((c) => c.command.slice(0, 3))).toEqual([
      ["asc", "certificates", "developer-id-check"],
      ["asc", "validate", "--app"],
      ["asc", "web", "agreements"],
    ]);
    expect(await pathExists(path.dirname(observedKeyPath))).toBe(false);
  });

  test("reports not-ready when developer-id-check flags actionRequired or agreements are pending", async () => {
    const { runner } = makeRunner((command) => {
      if (command[1] === "certificates") {
        return {
          exitCode: 1,
          stdout: JSON.stringify({ actionRequired: true }),
          stderr: "legacy G1 Developer ID cert found",
        };
      }
      return {
        exitCode: 0,
        stdout: JSON.stringify({
          pending: true,
          pendingAgreementIds: ["AGR-2026"],
        }),
      };
    });

    const summary = await validateReleaseReadiness({
      runner,
      appleId: "apple@sjer.red",
    });

    expect(summary.ready).toBe(false);
    expect(summary.developerIdCheck.ok).toBe(false);
    expect(summary.developerIdCheck.actionRequired).toBe(true);
    expect(summary.developerIdCheck.exitCode).toBe(1);
    expect(summary.developerIdCheck.stderr).toBe(
      "legacy G1 Developer ID cert found",
    );
    expect(summary.agreements?.ok).toBe(false);
    expect(summary.agreements?.pending).toBe(true);
    expect(summary.agreements?.pendingAgreementIds).toEqual(["AGR-2026"]);
  });

  test("fails loudly when asc exits 0 with invalid JSON", async () => {
    const { runner } = makeRunner(() => ({
      exitCode: 0,
      stdout: "not-json",
    }));
    await expect(validateReleaseReadiness({ runner })).rejects.toThrow(
      /without valid JSON output/,
    );
  });
});
