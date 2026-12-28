import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { z } from "zod";

/**
 * Keychain-backed cache for 1Password service-account reads.
 *
 * The whole 1Password account shares one daily read budget, and agents call
 * credentialed tools (kubectl through its exec plugin, talosctl, aws) many
 * times an hour. Each `op://` reference is cached as one generic-password item
 * (service {@link CACHE_SERVICE}, account `sha256(ref)`) holding the value and
 * when it was fetched; entries older than the TTL are read again.
 *
 * The cache lives in the login Keychain, next to the service-account token
 * that already unlocks every one of these values, so it adds no new trust
 * boundary. Items are created through Security.framework (`Bun.secrets`), so
 * values never appear in a process argument list.
 *
 * Keychain ACLs trust the creating binary by its code signature. Only the
 * installed toolkit binary, which `install:local` signs with the operator's
 * Developer ID, uses the cache: an ad-hoc or interpreter-run toolkit would hit
 * an access prompt that blocks unattended agents.
 */

export const CACHE_SERVICE = "toolkit-credential-cache";

/**
 * One day. The account's daily budget (1,000 requests on the current plan) is
 * shared by every host and agent, and the cached values rarely rotate; after a
 * rotation, `toolkit credentials flush NAME` drops the stale entry.
 */
export const DEFAULT_CACHE_TTL_SECONDS = 86_400;

/** Mirrors `installPaths().binary` in scripts/install-core.ts. */
export function installedToolkitPath(
  platform: NodeJS.Platform = process.platform,
): string {
  return path.join(
    os.homedir(),
    ".local",
    "bin",
    platform === "win32" ? "toolkit.exe" : "toolkit",
  );
}

export type CredentialCache = {
  get: (ref: string) => Promise<string | null>;
  set: (ref: string, value: string) => Promise<void>;
  delete: (ref: string) => Promise<boolean>;
};

export type SecretStore = {
  get: (options: { service: string; name: string }) => Promise<string | null>;
  set: (options: {
    service: string;
    name: string;
    value: string;
  }) => Promise<void>;
  delete: (options: { service: string; name: string }) => Promise<boolean>;
};

const CacheEntrySchema = z.strictObject({
  value: z.string().min(1),
  fetchedAt: z.number().int().nonnegative(),
});

function accountFor(ref: string): string {
  return createHash("sha256").update(ref).digest("hex");
}

export function createCredentialCache(options: {
  readonly store: SecretStore;
  readonly ttlSeconds: number;
  readonly now?: () => number;
}): CredentialCache {
  const now = options.now ?? Date.now;
  const ttlMs = options.ttlSeconds * 1000;
  return {
    async get(ref) {
      const raw = await options.store.get({
        service: CACHE_SERVICE,
        name: accountFor(ref),
      });
      if (raw === null) return null;
      const parsed = CacheEntrySchema.safeParse(JSON.parse(raw));
      // An entry this cache did not write is a contract break, not a miss.
      if (!parsed.success) {
        throw new Error(
          `toolkit: credential cache entry for ${accountFor(ref).slice(0, 12)}… is malformed; run \`toolkit credentials flush\``,
        );
      }
      const age = now() - parsed.data.fetchedAt;
      return age >= 0 && age < ttlMs ? parsed.data.value : null;
    },
    async set(ref, value) {
      await options.store.set({
        service: CACHE_SERVICE,
        name: accountFor(ref),
        value: JSON.stringify({ value, fetchedAt: now() }),
      });
    },
    async delete(ref) {
      return options.store.delete({
        service: CACHE_SERVICE,
        name: accountFor(ref),
      });
    },
  };
}

/**
 * The live cache, or null when this process must not use it: when the TTL is
 * zero, on Linux, or on macOS when this is not the installed, Developer-ID-
 * signed toolkit binary. On Windows, DPAPI scopes secrets to the user rather
 * than a code signature, so both installed and source runs share the cache.
 */
export function liveCredentialCache(
  ttlSeconds: number,
  platform: NodeJS.Platform = process.platform,
): CredentialCache | null {
  if (ttlSeconds <= 0) return null;
  if (platform === "win32") {
    return createCredentialCache({
      store: createWindowsDpapiSecretStore(),
      ttlSeconds,
    });
  }
  if (platform !== "darwin") return null;
  return process.execPath === installedToolkitPath(platform)
    ? createCredentialCache({ store: Bun.secrets, ttlSeconds })
    : null;
}

/**
 * Windows CurrentUser DPAPI secret store.
 *
 * Win32 Credential Manager (`CredWriteW` / `Bun.secrets`) enforces a 2,560-byte
 * `CRED_MAX_CREDENTIAL_BLOB_SIZE` cap (too small for kubeconfig/Talos certs)
 * and fails with `ERROR_ACCESS_DENIED` inside restricted sandboxes. DPAPI
 * (`ProtectedData` with `DataProtectionScope.CurrentUser`) encrypts blobs to
 * the Windows user with no size ceiling, requires no binary code signing, and
 * works in both interactive and non-interactive sessions under the same user.
 *
 * Plaintext and ciphertext are passed over stdin/stdout only — never in CLI
 * arguments or environment variables.
 */

export type DpapiCodec = {
  protect: (plaintext: string) => Promise<string>;
  unprotect: (ciphertext: string) => Promise<string>;
};

export type WindowsSecretStoreOptions = {
  readonly rootDir?: string;
  readonly codec?: DpapiCodec;
};

const SAFE_SEGMENT = /^[\w.-]+$/;

const PROTECT_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  "[Console]::InputEncoding = [System.Text.UTF8Encoding]::new($false)",
  "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)",
  "Add-Type -AssemblyName System.Security",
  "$plain = [Console]::In.ReadToEnd()",
  "$bytes = [System.Text.Encoding]::UTF8.GetBytes($plain)",
  "$protected = [System.Security.Cryptography.ProtectedData]::Protect($bytes, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)",
  "[Console]::Out.Write([Convert]::ToBase64String($protected))",
].join("; ");

const UNPROTECT_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  "[Console]::InputEncoding = [System.Text.UTF8Encoding]::new($false)",
  "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)",
  "Add-Type -AssemblyName System.Security",
  "$encoded = [Console]::In.ReadToEnd().Trim()",
  "$bytes = [Convert]::FromBase64String($encoded)",
  "$plain = [System.Security.Cryptography.ProtectedData]::Unprotect($bytes, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)",
  "[Console]::Out.Write([System.Text.Encoding]::UTF8.GetString($plain))",
].join("; ");

export function defaultWindowsSecretsDir(
  env: Readonly<Record<string, string | undefined>> = Bun.env,
  home: string = os.homedir(),
): string {
  const localAppData = env["LOCALAPPDATA"];
  const base =
    localAppData !== undefined && localAppData.length > 0
      ? localAppData
      : path.join(home, "AppData", "Local");
  return path.join(base, "toolkit", "secrets");
}

export function sanitizeSecretSegment(segment: string, label: string): string {
  const trimmed = segment.trim();
  if (trimmed === "." || trimmed === ".." || trimmed.length === 0) {
    throw new Error(`toolkit: invalid Windows secret ${label}`);
  }
  const safe = SAFE_SEGMENT.test(trimmed)
    ? trimmed
    : trimmed.replaceAll(/[^\w.-]/g, "_");
  if (safe === "." || safe === "..") {
    throw new Error(`toolkit: invalid Windows secret ${label}`);
  }
  return safe;
}

export function windowsSecretFilePath(
  rootDir: string,
  options: { service: string; name: string },
): string {
  const service = sanitizeSecretSegment(options.service, "service");
  const name = sanitizeSecretSegment(options.name, "account");
  return path.join(rootDir, service, `${name}.dpapi`);
}

function errorCode(error: unknown): unknown {
  return error instanceof Error && "code" in error ? error.code : undefined;
}

async function runPowerShellCodec(
  script: string,
  stdinText: string,
  operation: "protect" | "unprotect",
): Promise<string> {
  const child = Bun.spawn(
    [
      "powershell.exe",
      "-NoProfile",
      "-NonInteractive",
      "-ExecutionPolicy",
      "Bypass",
      "-Command",
      script,
    ],
    {
      stdin: new TextEncoder().encode(stdinText),
      stdout: "pipe",
      stderr: "pipe",
      windowsHide: true,
    },
  );
  const [stdout, stderr, exit] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (exit !== 0) {
    const detail = stderr.trim().split(/\r?\n/u)[0] ?? `exit ${String(exit)}`;
    throw new Error(`toolkit: Windows DPAPI ${operation} failed: ${detail}`);
  }
  return stdout;
}

export const defaultWindowsDpapiCodec: DpapiCodec = {
  protect: (plaintext) =>
    runPowerShellCodec(PROTECT_SCRIPT, plaintext, "protect"),
  unprotect: (ciphertext) =>
    runPowerShellCodec(UNPROTECT_SCRIPT, ciphertext, "unprotect"),
};

export const SERVICE_ACCOUNT_KEYCHAIN_SERVICE =
  "monorepo-homelab-1password-service-account";

export const SERVICE_ACCOUNT_ENROLLMENT_MACOS =
  "swift scripts/onepassword/enroll-service-account.swift";

export const SERVICE_ACCOUNT_ENROLLMENT_WINDOWS =
  "pwsh scripts/onepassword/enroll-service-account.ps1";

export function serviceAccountEnrollment(platform: NodeJS.Platform): string {
  return platform === "win32"
    ? SERVICE_ACCOUNT_ENROLLMENT_WINDOWS
    : SERVICE_ACCOUNT_ENROLLMENT_MACOS;
}

export function workstationSecretEnrollment(
  service: string,
  ref: string,
  platform: NodeJS.Platform,
): string {
  return platform === "win32"
    ? `pwsh scripts/onepassword/enroll-workstation-secret.ps1 -Service ${service} -Ref ${ref}`
    : `swift scripts/onepassword/enroll-workstation-secret.swift --service ${service} --ref ${ref}`;
}

export function credentialError(
  name: string,
  description: string,
  enrollment: string,
): Error {
  return new Error(
    `toolkit: ${name} (${description}) is not set and could not be resolved. Enroll it with: ${enrollment}`,
  );
}

export function resolveWindowsSecretStore(options: {
  readonly explicitStore?:
    | ReturnType<typeof createWindowsDpapiSecretStore>
    | null
    | undefined;
  readonly explicitPlatform?: NodeJS.Platform | undefined;
  readonly platform: NodeJS.Platform;
  readonly liveSubprocesses: boolean;
}): ReturnType<typeof createWindowsDpapiSecretStore> | null {
  if (options.explicitStore !== undefined) return options.explicitStore;
  const shouldUseWindowsStore =
    options.platform === "win32" &&
    (options.liveSubprocesses || options.explicitPlatform === "win32");
  return shouldUseWindowsStore ? createWindowsDpapiSecretStore() : null;
}

export async function readStoredSecret(options: {
  readonly service: string;
  readonly platform: NodeJS.Platform;
  readonly liveSubprocesses: boolean;
  readonly secretStore: ReturnType<typeof createWindowsDpapiSecretStore> | null;
  readonly run: (
    argv: string[],
    extraEnvironment?: Readonly<Record<string, string>>,
  ) => Promise<{ exit: number; stdout: string; stderr: string }>;
}): Promise<string | null> {
  if (options.secretStore !== null) {
    const raw = await options.secretStore.get({
      service: options.service,
      name: os.userInfo().username,
    });
    const value = raw?.trim() ?? "";
    return value.length > 0 ? value : null;
  }
  if (options.liveSubprocesses && options.platform !== "darwin") {
    throw new Error(
      `toolkit: Keychain credential ${options.service} requires macOS or Windows DPAPI; on other hosts set the variable or use a config op:// override.`,
    );
  }
  const result = await options.run([
    "security",
    "find-generic-password",
    "-a",
    os.userInfo().username,
    "-s",
    options.service,
    "-w",
  ]);
  if (result.exit !== 0) return null;
  const value = result.stdout.trim();
  return value.length > 0 ? value : null;
}

export function createWindowsDpapiSecretStore(
  options: WindowsSecretStoreOptions = {},
): {
  get: (target: { service: string; name: string }) => Promise<string | null>;
  set: (target: {
    service: string;
    name: string;
    value: string;
  }) => Promise<void>;
  delete: (target: { service: string; name: string }) => Promise<boolean>;
} {
  const rootDir = options.rootDir ?? defaultWindowsSecretsDir();
  const codec = options.codec ?? defaultWindowsDpapiCodec;
  return {
    async get(target) {
      const filePath = windowsSecretFilePath(rootDir, target);
      let raw: string;
      try {
        raw = await readFile(filePath, "utf8");
      } catch (error) {
        if (errorCode(error) === "ENOENT") return null;
        throw error;
      }
      const encoded = raw.trim();
      return encoded.length === 0 ? null : codec.unprotect(encoded);
    },
    async set(target) {
      const filePath = windowsSecretFilePath(rootDir, target);
      await mkdir(path.dirname(filePath), { recursive: true, mode: 0o700 });
      const encoded = await codec.protect(target.value);
      const tempPath = `${filePath}.${randomUUID()}.tmp`;
      await writeFile(tempPath, `${encoded}\n`, {
        encoding: "utf8",
        mode: 0o600,
      });
      await rename(tempPath, filePath);
    },
    async delete(target) {
      const filePath = windowsSecretFilePath(rootDir, target);
      try {
        await rm(filePath);
        return true;
      } catch (error) {
        if (errorCode(error) === "ENOENT") return false;
        throw error;
      }
    },
  };
}
