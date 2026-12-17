/**
 * App Store Connect (`asc`) release, notarization, ephemeral 1Password signing
 * keychain, and readiness-validation helpers.
 *
 * All subprocesses flow through {@link ProcessRunner} so unit tests run 100%
 * offline on Linux and macOS without touching Apple services, 1Password, or
 * any macOS keychain.
 */
import {
  normalizePrivateKeyPem,
  readOnePasswordSigningMaterial,
  redactSecretValues,
  runNotarizeWithAsc,
  runWithAscApiKeyEnv,
  runWithEphemeralKeychain,
} from "./asc-internal.ts";
import {
  runReadinessChecks,
  type AgreementsStatusResult,
  type AppValidateResult,
  type DeveloperIdCheckResult,
} from "./asc-readiness.ts";
import { bunRunner, type ProcessRunner, type RunOptions } from "./runner.ts";

// ─── Types ──────────────────────────────────────────────────────────────────

export type AscApiKeyCredentials = {
  readonly keyId: string;
  readonly issuerId: string;
  readonly privateKey: string;
};

export type AscApiKeyEnv = Readonly<Record<string, string | undefined>>;

export type AscPlatform = "IOS" | "MAC_OS" | "TV_OS" | "VISION_OS";

export type NotarizeWithAscOptions = {
  readonly file: string;
  readonly credentials: AscApiKeyCredentials;
  readonly runner?: ProcessRunner | undefined;
  readonly cwd?: string | undefined;
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  readonly ascBin?: string | undefined;
  readonly pollInterval?: string | undefined;
  readonly timeout?: string | undefined;
  readonly staple?: boolean | undefined;
};

export type NotarizeWithAscResult = {
  readonly file: string;
  readonly packagedZip: boolean;
  readonly stapled: boolean;
  readonly submissionId?: string | undefined;
  readonly status?: string | undefined;
  readonly rawSubmission: unknown;
};

export type OnePasswordSigningIdentityOptions = {
  readonly vault: string;
  readonly item: string;
  readonly section?: string | undefined;
  readonly p12Base64Field?: string | undefined;
  readonly p12PasswordField?: string | undefined;
  readonly opCommand?: readonly string[] | undefined;
  readonly ascBin?: string | undefined;
  readonly addAppleIntermediates?: boolean | undefined;
  readonly addToSearchList?: boolean | undefined;
  readonly expectedCertificateSha256?: string | undefined;
  readonly runner?: ProcessRunner | undefined;
  readonly cwd?: string | undefined;
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
};

export type EphemeralSigningIdentity = {
  readonly keychainPath: string;
  readonly identityPath: string;
};

export type AscSigningKeychainInstallCommandOptions = {
  readonly identityPath: string;
  readonly identityPasswordFile: string;
  readonly keychainPath: string;
  readonly keychainPasswordFile: string;
  readonly ascBin?: string | undefined;
  readonly addAppleIntermediates?: boolean | undefined;
  readonly addToSearchList?: boolean | undefined;
  readonly expectedCertificateSha256?: string | undefined;
};

export type AscValidateCommandOptions = {
  readonly appId: string;
  readonly ascBin?: string | undefined;
  readonly version?: string | undefined;
  readonly versionId?: string | undefined;
  readonly platform?: AscPlatform | undefined;
  readonly strict?: boolean | undefined;
};

export type ReleaseReadinessSummary = {
  readonly ready: boolean;
  readonly developerIdCheck: DeveloperIdCheckResult;
  readonly appValidation?: AppValidateResult | undefined;
  readonly agreements?: AgreementsStatusResult | undefined;
};

export type ValidateReleaseReadinessOptions = {
  readonly runner?: ProcessRunner | undefined;
  readonly credentials?: AscApiKeyCredentials | undefined;
  readonly appId?: string | undefined;
  readonly version?: string | undefined;
  readonly versionId?: string | undefined;
  readonly platform?: AscPlatform | undefined;
  readonly appleId?: string | undefined;
  readonly ascBin?: string | undefined;
  readonly cwd?: string | undefined;
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
};

// ─── Pure command builders ──────────────────────────────────────────────────

export function redactSecrets(
  text: string,
  secrets: readonly string[],
): string {
  return redactSecretValues(text, secrets);
}

export function ascNotarizationPackageCommand(
  appPath: string,
  outputZipPath: string,
  ascBin = "asc",
): string[] {
  return [
    ascBin,
    "notarization",
    "package",
    "--file",
    appPath,
    "--output-path",
    outputZipPath,
    "--output",
    "json",
  ];
}

export function ascNotarizationSubmitCommand(
  filePath: string,
  options?: {
    readonly ascBin?: string | undefined;
    readonly pollInterval?: string | undefined;
    readonly timeout?: string | undefined;
  },
): string[] {
  return [
    options?.ascBin ?? "asc",
    "notarization",
    "submit",
    "--file",
    filePath,
    "--wait",
    ...(options?.pollInterval === undefined
      ? []
      : ["--poll-interval", options.pollInterval]),
    ...(options?.timeout === undefined ? [] : ["--timeout", options.timeout]),
    "--output",
    "json",
  ];
}

export function ascNotarizationStapleCommand(
  filePath: string,
  ascBin = "asc",
): string[] {
  return [
    ascBin,
    "notarization",
    "staple",
    "--file",
    filePath,
    "--confirm",
    "--output",
    "json",
  ];
}

export function ascNotarizationValidateCommand(
  filePath: string,
  ascBin = "asc",
): string[] {
  return [
    ascBin,
    "notarization",
    "validate",
    "--file",
    filePath,
    "--output",
    "json",
  ];
}

export function ascSigningKeychainInstallCommand(
  options: AscSigningKeychainInstallCommandOptions,
): string[] {
  return [
    options.ascBin ?? "asc",
    "signing",
    "keychain",
    "install",
    "--identity",
    options.identityPath,
    "--identity-password-file",
    options.identityPasswordFile,
    "--keychain",
    options.keychainPath,
    "--keychain-password-file",
    options.keychainPasswordFile,
    ...((options.addAppleIntermediates ?? true)
      ? ["--add-apple-intermediates"]
      : []),
    ...((options.addToSearchList ?? true) ? ["--add-to-search-list"] : []),
    ...(options.expectedCertificateSha256 === undefined
      ? []
      : ["--expected-certificate-sha256", options.expectedCertificateSha256]),
    "--confirm",
  ];
}

export function ascSigningKeychainDeleteCommand(
  keychainPath: string,
  ascBin = "asc",
): string[] {
  return [
    ascBin,
    "signing",
    "keychain",
    "delete",
    "--keychain",
    keychainPath,
    "--confirm",
  ];
}

export function ascDeveloperIdCheckCommand(ascBin = "asc"): string[] {
  return [
    ascBin,
    "certificates",
    "developer-id-check",
    "--strict",
    "--output",
    "json",
  ];
}

export function ascValidateCommand(
  options: AscValidateCommandOptions,
): string[] {
  return [
    options.ascBin ?? "asc",
    "validate",
    "--app",
    options.appId,
    ...(options.version === undefined ? [] : ["--version", options.version]),
    ...(options.versionId === undefined
      ? []
      : ["--version-id", options.versionId]),
    ...(options.platform === undefined ? [] : ["--platform", options.platform]),
    ...((options.strict ?? true) ? ["--strict"] : []),
    "--output",
    "json",
  ];
}

export function ascWebAgreementsStatusCommand(
  appleId: string,
  ascBin = "asc",
): string[] {
  return [
    ascBin,
    "web",
    "agreements",
    "status",
    "--apple-id",
    appleId,
    "--output",
    "json",
  ];
}

// ─── Ephemeral .p8 API key env ──────────────────────────────────────────────

/** Read `ASC_KEY_ID`, `ASC_ISSUER_ID`, and `ASC_PRIVATE_KEY` from `env`. */
export function ascApiKeyCredentialsFromEnv(
  env: Readonly<Record<string, string | undefined>> = Bun.env,
): AscApiKeyCredentials {
  const required = ["ASC_KEY_ID", "ASC_ISSUER_ID", "ASC_PRIVATE_KEY"] as const;
  const missing = required.filter((name) => {
    const value = env[name];
    return value === undefined || value.trim().length === 0;
  });
  if (missing.length > 0) {
    throw new Error(
      `Missing required App Store Connect API key environment variable(s): ${missing.join(", ")}`,
    );
  }
  return {
    keyId: (env["ASC_KEY_ID"] ?? "").trim(),
    issuerId: (env["ASC_ISSUER_ID"] ?? "").trim(),
    privateKey: env["ASC_PRIVATE_KEY"] ?? "",
  };
}

/** Stage `ASC_PRIVATE_KEY` into a `0600` temp file and run `fn` with `ASC_*` env. */
export async function withAscApiKeyEnv<T>(
  credentials: AscApiKeyCredentials,
  fn: (env: AscApiKeyEnv) => Promise<T>,
  options?: {
    readonly baseEnv?: Readonly<Record<string, string | undefined>> | undefined;
  },
): Promise<T> {
  return runWithAscApiKeyEnv(credentials, fn, options?.baseEnv);
}

// ─── Notarization ───────────────────────────────────────────────────────────

/** Package (if `.app`), submit with `--wait`, staple, and validate via `asc`. */
export async function notarizeWithAsc(
  options: NotarizeWithAscOptions,
): Promise<NotarizeWithAscResult> {
  const file = options.file.trim();
  if (file.length === 0) {
    throw new Error("notarizeWithAsc requires a non-empty file path");
  }
  const runner = options.runner ?? bunRunner;
  const ascBin = options.ascBin ?? "asc";
  const isAppBundle = file.toLowerCase().endsWith(".app");
  const shouldStaple = options.staple ?? !file.toLowerCase().endsWith(".zip");
  const secrets = [
    options.credentials.privateKey,
    normalizePrivateKeyPem(options.credentials.privateKey),
  ];

  return withAscApiKeyEnv(
    options.credentials,
    (ascEnv) =>
      runNotarizeWithAsc({
        file,
        runner,
        runOptions: { cwd: options.cwd, env: ascEnv },
        secrets,
        isAppBundle,
        shouldStaple,
        buildPackageCommand: (app, zip) =>
          ascNotarizationPackageCommand(app, zip, ascBin),
        buildSubmitCommand: (uploadPath) =>
          ascNotarizationSubmitCommand(uploadPath, {
            ascBin,
            pollInterval: options.pollInterval,
            timeout: options.timeout,
          }),
        buildStapleCommand: (target) =>
          ascNotarizationStapleCommand(target, ascBin),
        buildValidateCommand: (target) =>
          ascNotarizationValidateCommand(target, ascBin),
      }),
    { baseEnv: options.env },
  );
}

// ─── 1Password signing identity in throwaway macOS keychain ─────────────────

/**
 * Load a `.p12` identity from 1Password into a dedicated throwaway macOS
 * keychain via `asc signing keychain install`, run `fn`, and always delete the
 * keychain and temp directory afterwards.
 */
export async function withOnePasswordSigningIdentity<T>(
  options: OnePasswordSigningIdentityOptions,
  fn: (identity: EphemeralSigningIdentity) => Promise<T>,
): Promise<T> {
  const vault = options.vault.trim();
  const item = options.item.trim();
  if (vault.length === 0) {
    throw new Error(
      "withOnePasswordSigningIdentity requires a non-empty vault",
    );
  }
  if (item.length === 0) {
    throw new Error("withOnePasswordSigningIdentity requires a non-empty item");
  }

  const runner = options.runner ?? bunRunner;
  const ascBin = options.ascBin ?? "asc";
  const runOptions: RunOptions = { cwd: options.cwd, env: options.env };
  const material = await readOnePasswordSigningMaterial({
    runner,
    runOptions,
    opCommand: options.opCommand ?? ["op"],
    vault,
    item,
    section: options.section,
    p12Base64Field: options.p12Base64Field ?? "p12_base64",
    p12PasswordField: options.p12PasswordField ?? "p12_password",
  });

  return runWithEphemeralKeychain(
    {
      runner,
      runOptions,
      ...material,
      buildInstallCommand: (paths) =>
        ascSigningKeychainInstallCommand({
          ascBin,
          ...paths,
          addAppleIntermediates: options.addAppleIntermediates,
          addToSearchList: options.addToSearchList,
          expectedCertificateSha256: options.expectedCertificateSha256,
        }),
      buildDeleteCommand: (keychainPath) =>
        ascSigningKeychainDeleteCommand(keychainPath, ascBin),
    },
    fn,
  );
}

// ─── Release readiness validation ───────────────────────────────────────────

/** Run `developer-id-check` plus optional `validate` and `web agreements status`. */
export async function validateReleaseReadiness(
  options: ValidateReleaseReadinessOptions = {},
): Promise<ReleaseReadinessSummary> {
  const runner = options.runner ?? bunRunner;
  const ascBin = options.ascBin ?? "asc";
  const secrets =
    options.credentials === undefined
      ? []
      : [
          options.credentials.privateKey,
          normalizePrivateKeyPem(options.credentials.privateKey),
        ];

  const appId = options.appId?.trim();
  if (
    options.appId !== undefined &&
    (appId === undefined || appId.length === 0)
  ) {
    throw new Error("validateReleaseReadiness appId must be non-empty");
  }
  const appleId = options.appleId?.trim();
  if (
    options.appleId !== undefined &&
    (appleId === undefined || appleId.length === 0)
  ) {
    throw new Error("validateReleaseReadiness appleId must be non-empty");
  }

  const execute = (
    env: Readonly<Record<string, string | undefined>> | undefined,
  ): Promise<ReleaseReadinessSummary> =>
    runReadinessChecks({
      context: { runner, runOptions: { cwd: options.cwd, env }, secrets },
      developerIdCommand: ascDeveloperIdCheckCommand(ascBin),
      ...(appId === undefined
        ? {}
        : {
            appValidation: {
              appId,
              command: ascValidateCommand({
                appId,
                ascBin,
                version: options.version,
                versionId: options.versionId,
                platform: options.platform,
                strict: true,
              }),
            },
          }),
      ...(appleId === undefined
        ? {}
        : {
            agreements: {
              appleId,
              command: ascWebAgreementsStatusCommand(appleId, ascBin),
            },
          }),
    });

  if (options.credentials !== undefined) {
    return withAscApiKeyEnv(options.credentials, execute, {
      baseEnv: options.env,
    });
  }
  return execute(options.env);
}
