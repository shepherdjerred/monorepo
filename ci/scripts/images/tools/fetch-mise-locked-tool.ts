#!/usr/bin/env bun

/**
 * Download and SHA-256-verify a single platform artifact pinned in `mise.lock`.
 *
 * Bind-mounted into Dockerfile `RUN` steps alongside `mise.lock` so neither
 * this helper nor the lockfile enters final image layers.
 *
 * Usage:
 *   bun fetch-mise-locked-tool.ts <tool-key> <output-path> \
 *     [--expected-version <version>] [--lockfile <path>]
 */

const SHA256_PREFIX = "sha256:";
const SHA256_PATTERN = /^sha256:[a-f0-9]{64}$/;
const MAX_ATTEMPTS = 5;
const INITIAL_RETRY_DELAY_MS = 1000;
const DOWNLOAD_TIMEOUT_MS = 120_000;

function readProp(value: unknown, key: string): unknown {
  return typeof value === "object" && value !== null
    ? Reflect.get(value, key)
    : undefined;
}

function parseArgs(argv: readonly string[]): {
  toolKey: string;
  outputPath: string;
  expectedVersion: string | undefined;
  lockfilePath: string;
} {
  const positional: string[] = [];
  let expectedVersion: string | undefined;
  let lockfilePath = "/tmp/tools.lock";

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === undefined) continue;
    if (arg === "--expected-version") {
      expectedVersion = argv[++i];
      if (expectedVersion === undefined || expectedVersion === "") {
        throw new Error("--expected-version requires a non-empty value");
      }
    } else if (arg === "--lockfile") {
      const value = argv[++i];
      if (value === undefined || value === "") {
        throw new Error("--lockfile requires a non-empty value");
      }
      lockfilePath = value;
    } else if (arg.startsWith("--")) {
      throw new Error(`Unknown option: ${arg}`);
    } else {
      positional.push(arg);
    }
  }

  const [toolKey, outputPath] = positional;
  if (
    toolKey === undefined ||
    outputPath === undefined ||
    positional.length !== 2
  ) {
    throw new Error(
      "Usage: fetch-mise-locked-tool.ts <tool-key> <output-path> [--expected-version <version>] [--lockfile <path>]",
    );
  }
  return { toolKey, outputPath, expectedVersion, lockfilePath };
}

function resolveLinuxPlatform(): "linux-x64" | "linux-arm64" {
  if (process.arch === "arm64") return "linux-arm64";
  if (process.arch === "x64") return "linux-x64";
  throw new Error(`Unsupported architecture: ${process.arch}`);
}

async function downloadWithRetries(url: string): Promise<Uint8Array> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    try {
      const response = await fetch(url, {
        redirect: "follow",
        signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
      });
      if (!response.ok) {
        throw new Error(`HTTP ${String(response.status)} downloading ${url}`);
      }
      return new Uint8Array(await response.arrayBuffer());
    } catch (error) {
      lastError = error;
      if (attempt < MAX_ATTEMPTS) {
        const delayMs = INITIAL_RETRY_DELAY_MS * 2 ** (attempt - 1);
        console.error(
          `Attempt ${String(attempt)}/${String(MAX_ATTEMPTS)} failed for ${url}; retrying in ${String(delayMs)}ms...`,
        );
        await Bun.sleep(delayMs);
      }
    }
  }
  throw new Error(
    `Failed to download ${url} after ${String(MAX_ATTEMPTS)} attempts`,
    { cause: lastError },
  );
}

async function main(): Promise<void> {
  const { toolKey, outputPath, expectedVersion, lockfilePath } = parseArgs(
    Bun.argv.slice(2),
  );
  const platform = resolveLinuxPlatform();
  const parsed: unknown = Bun.TOML.parse(await Bun.file(lockfilePath).text());
  const toolEntries = readProp(readProp(parsed, "tools"), toolKey);
  const entry: unknown = Array.isArray(toolEntries)
    ? toolEntries[0]
    : undefined;
  if (typeof entry !== "object" || entry === null) {
    throw new Error(`Tool "${toolKey}" is missing from ${lockfilePath}`);
  }
  const version = readProp(entry, "version");
  if (typeof version !== "string" || version === "") {
    throw new TypeError(
      `Tool "${toolKey}" has no valid version in ${lockfilePath}`,
    );
  }
  if (expectedVersion !== undefined && version !== expectedVersion) {
    throw new Error(
      `Tool "${toolKey}" version mismatch: expected "${expectedVersion}", found "${version}" in ${lockfilePath}`,
    );
  }

  const artifact = readProp(entry, `platforms.${platform}`);
  const rawUrl = readProp(artifact, "url");
  if (typeof rawUrl !== "string") {
    throw new TypeError(
      `Tool "${toolKey}" is missing URL for ${platform} in ${lockfilePath}`,
    );
  }
  const url = new URL(rawUrl);
  if (url.protocol !== "https:") {
    throw new Error(
      `Tool "${toolKey}" URL must use https: (got ${url.protocol})`,
    );
  }
  const rawChecksum = readProp(artifact, "checksum");
  if (typeof rawChecksum !== "string" || !SHA256_PATTERN.test(rawChecksum)) {
    throw new TypeError(
      `Tool "${toolKey}" for ${platform} has invalid or missing SHA-256 checksum in ${lockfilePath}`,
    );
  }

  const expectedHex = rawChecksum.slice(SHA256_PREFIX.length);
  const bytes = await downloadWithRetries(url.href);
  const actualHex = new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
  if (actualHex !== expectedHex) {
    throw new Error(
      `SHA-256 mismatch for "${toolKey}" (${platform}): expected ${expectedHex}, got ${actualHex}`,
    );
  }

  await Bun.write(outputPath, bytes);
}

await main();
