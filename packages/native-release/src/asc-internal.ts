/**
 * Internal implementation helpers for `@shepherdjerred/native-release/asc`.
 */
import { randomBytes } from "node:crypto";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { z } from "zod";
import type { ProcessRunner, RunOptions } from "./runner.ts";

const REDACTED = "[REDACTED]";
const ESCAPED_NEWLINE = String.raw`\n`;

const SubmissionSchema = z
  .object({
    id: z.string().optional(),
    submissionId: z.string().optional(),
    submission_id: z.string().optional(),
    status: z.string().optional(),
    data: z
      .object({
        id: z.string().optional(),
        attributes: z
          .object({
            status: z.string().optional(),
          })
          .optional(),
      })
      .optional(),
  })
  .loose();

export function redactSecretValues(
  text: string,
  secrets: readonly string[],
): string {
  const tokens = new Set<string>();
  for (const secret of secrets) {
    if (secret.length === 0) continue;
    tokens.add(secret);
    const trimmed = secret.trim();
    if (trimmed.length >= 4) tokens.add(trimmed);
    for (const line of secret.split(/\r?\n/u)) {
      const candidate = line.trim();
      if (
        candidate.length >= 8 &&
        !candidate.startsWith("-----BEGIN ") &&
        !candidate.startsWith("-----END ")
      ) {
        tokens.add(candidate);
      }
    }
  }
  const ordered = [...tokens].toSorted((a, b) => b.length - a.length);
  let output = text;
  for (const token of ordered) {
    output = output.replaceAll(token, REDACTED);
  }
  return output;
}

export function sanitizeError(
  error: unknown,
  secrets: readonly string[],
): Error {
  if (error instanceof Error) {
    const sanitized = new Error(redactSecretValues(error.message, secrets));
    sanitized.name = error.name;
    if (error.stack !== undefined) {
      sanitized.stack = redactSecretValues(error.stack, secrets);
    }
    return sanitized;
  }
  return new Error(redactSecretValues(String(error), secrets));
}

export function normalizePrivateKeyPem(privateKey: string): string {
  if (privateKey.includes(ESCAPED_NEWLINE) && !privateKey.includes("\n")) {
    return privateKey.replaceAll(ESCAPED_NEWLINE, "\n");
  }
  return privateKey;
}

export async function captureRedacted(
  runner: ProcessRunner,
  command: readonly string[],
  options: RunOptions,
  secrets: readonly string[],
): Promise<string> {
  const result = await runner(command, { ...options, output: "capture" });
  if (result.exitCode !== 0) {
    const details = redactSecretValues(
      `${result.stdout}${result.stderr}`,
      secrets,
    );
    throw new Error(
      `${command.join(" ")} exited ${String(result.exitCode)}${details.length > 0 ? `\n${details}` : ""}`,
    );
  }
  return result.stdout;
}

export function parseSubmissionOutput(raw: string): {
  readonly rawSubmission: unknown;
  readonly submissionId?: string | undefined;
  readonly status?: string | undefined;
} {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    throw new Error("asc notarization submit produced empty JSON output");
  }
  let rawSubmission: unknown;
  try {
    rawSubmission = JSON.parse(trimmed);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(
      `asc notarization submit produced invalid JSON: ${message}`,
      { cause: error },
    );
  }
  const parsed = SubmissionSchema.safeParse(rawSubmission);
  const submissionId = parsed.success
    ? (parsed.data.id ??
      parsed.data.submissionId ??
      parsed.data.submission_id ??
      parsed.data.data?.id)
    : undefined;
  const status = parsed.success
    ? (parsed.data.status ?? parsed.data.data?.attributes?.status)
    : undefined;
  return { rawSubmission, submissionId, status };
}

export function buildOnePasswordRef(
  vault: string,
  item: string,
  field: string,
  section?: string,
): string {
  return section === undefined || section.trim().length === 0
    ? `op://${vault}/${item}/${field}`
    : `op://${vault}/${item}/${section}/${field}`;
}

export function decodeBase64Strict(
  encoded: string,
  fieldLabel: string,
): Buffer {
  const cleaned = encoded.replaceAll(/\s+/gu, "");
  if (
    cleaned.length === 0 ||
    cleaned.length % 4 !== 0 ||
    !/^[A-Za-z0-9+/]*={0,2}$/u.test(cleaned)
  ) {
    throw new Error(
      `1Password field "${fieldLabel}" does not contain valid base64 data`,
    );
  }
  const bytes = Buffer.from(cleaned, "base64");
  if (bytes.length === 0) {
    throw new Error(
      `1Password field "${fieldLabel}" decoded to an empty PKCS#12 payload`,
    );
  }
  return bytes;
}

export async function writeProtectedFile(
  filePath: string,
  data: string | Buffer,
): Promise<void> {
  await writeFile(filePath, data, { mode: 0o600 });
  await chmod(filePath, 0o600);
}

export type EphemeralKeychainSessionConfig = {
  readonly runner: ProcessRunner;
  readonly runOptions: RunOptions;
  readonly p12Bytes: Buffer;
  readonly p12Password: string;
  readonly secrets: readonly string[];
  readonly buildInstallCommand: (paths: {
    readonly identityPath: string;
    readonly identityPasswordFile: string;
    readonly keychainPath: string;
    readonly keychainPasswordFile: string;
  }) => readonly string[];
  readonly buildDeleteCommand: (keychainPath: string) => readonly string[];
};

export async function runWithAscApiKeyEnv<T>(
  credentials: {
    readonly keyId: string;
    readonly issuerId: string;
    readonly privateKey: string;
  },
  fn: (env: Readonly<Record<string, string | undefined>>) => Promise<T>,
  baseEnv?: Readonly<Record<string, string | undefined>>,
): Promise<T> {
  const keyId = credentials.keyId.trim();
  const issuerId = credentials.issuerId.trim();
  const privateKey = normalizePrivateKeyPem(credentials.privateKey);
  const secrets = [credentials.privateKey, privateKey];

  if (keyId.length === 0) throw new Error("ASC_KEY_ID must be non-empty");
  if (issuerId.length === 0) throw new Error("ASC_ISSUER_ID must be non-empty");
  if (privateKey.trim().length === 0) {
    throw new Error("ASC_PRIVATE_KEY must be non-empty");
  }

  const tempDir = await mkdtemp(path.join(tmpdir(), "asc-api-key-"));
  try {
    await chmod(tempDir, 0o700);
    const keyPath = path.join(tempDir, "AuthKey.p8");
    await writeProtectedFile(keyPath, privateKey);

    const childEnv: Record<string, string | undefined> = {
      ...(baseEnv ?? Bun.env),
    };
    delete childEnv["ASC_PRIVATE_KEY"];
    childEnv["ASC_KEY_ID"] = keyId;
    childEnv["ASC_ISSUER_ID"] = issuerId;
    childEnv["ASC_PRIVATE_KEY_PATH"] = keyPath;
    childEnv["ASC_BYPASS_KEYCHAIN"] = "1";
    childEnv["ASC_STRICT_AUTH"] = "1";
    childEnv["ASC_NO_PROMPT"] = "1";

    try {
      return await fn(childEnv);
    } catch (error) {
      throw sanitizeError(error, secrets);
    }
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}

export async function runNotarizeWithAsc(config: {
  readonly file: string;
  readonly runner: ProcessRunner;
  readonly runOptions: RunOptions;
  readonly secrets: readonly string[];
  readonly isAppBundle: boolean;
  readonly shouldStaple: boolean;
  readonly buildPackageCommand: (app: string, zip: string) => readonly string[];
  readonly buildSubmitCommand: (uploadPath: string) => readonly string[];
  readonly buildStapleCommand: (target: string) => readonly string[];
  readonly buildValidateCommand: (target: string) => readonly string[];
}): Promise<{
  readonly file: string;
  readonly packagedZip: boolean;
  readonly stapled: boolean;
  readonly submissionId?: string | undefined;
  readonly status?: string | undefined;
  readonly rawSubmission: unknown;
}> {
  let zipTempDir: string | undefined;
  try {
    let uploadPath = config.file;
    if (config.isAppBundle) {
      zipTempDir = await mkdtemp(path.join(tmpdir(), "asc-notarize-"));
      uploadPath = path.join(
        zipTempDir,
        `${path.basename(config.file, ".app") || "app"}.zip`,
      );
      await captureRedacted(
        config.runner,
        config.buildPackageCommand(config.file, uploadPath),
        config.runOptions,
        config.secrets,
      );
    }

    const submitStdout = await captureRedacted(
      config.runner,
      config.buildSubmitCommand(uploadPath),
      config.runOptions,
      config.secrets,
    );
    const { rawSubmission, submissionId, status } =
      parseSubmissionOutput(submitStdout);
    if (status !== undefined && status.toLowerCase() !== "accepted") {
      throw new Error(
        `Notarization submission${submissionId === undefined ? "" : ` ${submissionId}`} did not succeed (status: ${status})`,
      );
    }

    if (config.shouldStaple) {
      await captureRedacted(
        config.runner,
        config.buildStapleCommand(config.file),
        config.runOptions,
        config.secrets,
      );
      await captureRedacted(
        config.runner,
        config.buildValidateCommand(config.file),
        config.runOptions,
        config.secrets,
      );
    }

    return {
      file: config.file,
      packagedZip: config.isAppBundle,
      stapled: config.shouldStaple,
      submissionId,
      status,
      rawSubmission,
    };
  } finally {
    if (zipTempDir !== undefined) {
      await rm(zipTempDir, { recursive: true, force: true });
    }
  }
}

export async function readOnePasswordSigningMaterial(config: {
  readonly runner: ProcessRunner;
  readonly runOptions: RunOptions;
  readonly opCommand: readonly string[];
  readonly vault: string;
  readonly item: string;
  readonly section?: string | undefined;
  readonly p12Base64Field: string;
  readonly p12PasswordField: string;
}): Promise<{
  readonly p12Bytes: Buffer;
  readonly p12Password: string;
  readonly secrets: readonly string[];
}> {
  const secrets: string[] = [];
  const p12Base64 = await captureRedacted(
    config.runner,
    [
      ...config.opCommand,
      "read",
      "--no-newline",
      buildOnePasswordRef(
        config.vault,
        config.item,
        config.p12Base64Field,
        config.section,
      ),
    ],
    config.runOptions,
    secrets,
  );
  secrets.push(p12Base64);

  const p12Password = await captureRedacted(
    config.runner,
    [
      ...config.opCommand,
      "read",
      "--no-newline",
      buildOnePasswordRef(
        config.vault,
        config.item,
        config.p12PasswordField,
        config.section,
      ),
    ],
    config.runOptions,
    secrets,
  );
  secrets.push(p12Password);
  if (p12Password.length === 0) {
    throw new Error(
      `1Password field "${config.p12PasswordField}" is empty; cannot unlock PKCS#12 identity`,
    );
  }
  return {
    p12Bytes: decodeBase64Strict(p12Base64, config.p12Base64Field),
    p12Password,
    secrets,
  };
}

export async function runWithEphemeralKeychain<T>(
  config: EphemeralKeychainSessionConfig,
  fn: (identity: {
    readonly keychainPath: string;
    readonly identityPath: string;
  }) => Promise<T>,
): Promise<T> {
  const keychainPassword = randomBytes(32).toString("hex");
  const allSecrets = [...config.secrets, keychainPassword];
  const tempDir = await mkdtemp(path.join(tmpdir(), "asc-signing-identity-"));
  const identityPath = path.join(tempDir, "identity.p12");
  const identityPasswordFile = path.join(tempDir, "identity.password");
  const keychainPath = path.join(tempDir, "signing.keychain-db");
  const keychainPasswordFile = path.join(tempDir, "keychain.password");

  let keychainInstalled = false;
  let outcome:
    | { readonly ok: true; readonly value: T }
    | { readonly ok: false; readonly error: Error };
  let deleteError: Error | undefined;

  try {
    try {
      await chmod(tempDir, 0o700);
      await writeProtectedFile(identityPath, config.p12Bytes);
      await writeProtectedFile(identityPasswordFile, config.p12Password);
      await writeProtectedFile(keychainPasswordFile, keychainPassword);
      await captureRedacted(
        config.runner,
        config.buildInstallCommand({
          identityPath,
          identityPasswordFile,
          keychainPath,
          keychainPasswordFile,
        }),
        config.runOptions,
        allSecrets,
      );
      keychainInstalled = true;
      outcome = { ok: true, value: await fn({ keychainPath, identityPath }) };
    } catch (error) {
      outcome = { ok: false, error: sanitizeError(error, allSecrets) };
    }

    if (keychainInstalled) {
      try {
        await captureRedacted(
          config.runner,
          config.buildDeleteCommand(keychainPath),
          config.runOptions,
          allSecrets,
        );
      } catch (error) {
        deleteError = sanitizeError(error, allSecrets);
      }
    }
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }

  if (!outcome.ok) throw outcome.error;
  if (deleteError !== undefined) throw deleteError;
  return outcome.value;
}
