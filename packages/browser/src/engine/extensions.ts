import { createHash } from "node:crypto";
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { inflateRawSync } from "node:zlib";
import { z } from "zod";
import {
  type ExtensionManifest,
  type ExtensionManifestEntry,
  ExtensionManifestSchema,
  type ExtensionStatus,
} from "#contract/fleet-schemas.ts";

const FILTERING_MODE_STOCK = `export const defaultFilteringModes = {
    none: [],
    basic: [],
    optimal: [ 'all-urls' ],
    complete: [],
};`;

const FILTERING_MODE_COMPLETE = `export const defaultFilteringModes = {
    none: [],
    basic: [],
    optimal: [],
    complete: [ 'all-urls' ],
};`;

const KEY_PATTERN_PREFIX = "antiCapthaPredefinedApiKey = '";

const RulesetDetailsSchema = z.array(
  z.looseObject({
    id: z.string().optional(),
    enabled: z.boolean().optional(),
  }),
);

const UbolManifestSchema = z.looseObject({
  declarative_net_request: z
    .looseObject({
      rule_resources: z
        .array(
          z.looseObject({
            id: z.string().optional(),
            enabled: z.boolean().optional(),
          }),
        )
        .optional(),
    })
    .optional(),
});

const VersionStampsSchema = z.record(z.string(), z.string());

export async function loadExtensionManifest(
  manifestPath: string,
): Promise<ExtensionManifest> {
  const raw: unknown = JSON.parse(await readFile(manifestPath, "utf8"));
  return ExtensionManifestSchema.parse(raw);
}

export function resolveExtensionLoadDir(
  extensionsRoot: string,
  entry: ExtensionManifestEntry,
): string {
  const base = path.join(extensionsRoot, entry.id);
  return entry.manifestSubdir === "."
    ? base
    : path.join(base, entry.manifestSubdir);
}

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await stat(filePath);
    return true;
  } catch {
    return false;
  }
}

export async function inspectInstalledExtensions(
  extensionsRoot: string,
  manifest: ExtensionManifest,
): Promise<ExtensionStatus[]> {
  const results: ExtensionStatus[] = [];
  for (const entry of manifest.extensions) {
    const loadDir = resolveExtensionLoadDir(extensionsRoot, entry);
    const installed = await fileExists(path.join(loadDir, "manifest.json"));
    results.push({
      id: entry.id,
      version: entry.version,
      installed,
      path: loadDir,
    });
  }
  return results;
}

function findZipEocd(zipBytes: Buffer): number {
  const minOffset = Math.max(0, zipBytes.length - 65_557);
  for (let i = zipBytes.length - 22; i >= minOffset; i -= 1) {
    if (zipBytes.readUInt32LE(i) === 0x06_05_4b_50) return i;
  }
  throw new Error("Invalid ZIP archive: missing EOCD record");
}

function assertSafeTarget(resolvedDest: string, entryName: string): string {
  const target = path.resolve(resolvedDest, entryName);
  if (!target.startsWith(`${resolvedDest}${path.sep}`)) {
    throw new Error(`Unsafe ZIP entry path: ${entryName}`);
  }
  return target;
}

function decodeZipPayload(options: {
  readonly zipBytes: Buffer;
  readonly localHeaderOffset: number;
  readonly compressedSize: number;
  readonly compressionMethod: number;
  readonly entryName: string;
}): Buffer {
  const {
    zipBytes,
    localHeaderOffset,
    compressedSize,
    compressionMethod,
    entryName,
  } = options;
  if (zipBytes.readUInt32LE(localHeaderOffset) !== 0x04_03_4b_50) {
    throw new Error(`Invalid local ZIP header for ${entryName}`);
  }
  const localNameLen = zipBytes.readUInt16LE(localHeaderOffset + 26);
  const localExtraLen = zipBytes.readUInt16LE(localHeaderOffset + 28);
  const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
  const rawSlice = zipBytes.subarray(dataStart, dataStart + compressedSize);
  if (compressionMethod === 0) return rawSlice;
  if (compressionMethod === 8) return inflateRawSync(rawSlice);
  throw new Error(
    `Unsupported ZIP compression method ${String(compressionMethod)} for ${entryName}`,
  );
}

/**
 * Pure-TS ZIP extractor using `node:zlib` so extension unpacking works on
 * macOS, Linux, and Windows without shelling out to `unzip` or PowerShell.
 */
export async function extractZipBuffer(
  zipBytes: Buffer,
  destDir: string,
): Promise<void> {
  const eocdOffset = findZipEocd(zipBytes);
  const totalEntries = zipBytes.readUInt16LE(eocdOffset + 10);
  const centralDirOffset = zipBytes.readUInt32LE(eocdOffset + 16);
  const resolvedDest = path.resolve(destDir);

  await rm(resolvedDest, { recursive: true, force: true });
  await mkdir(resolvedDest, { recursive: true });

  let cursor = centralDirOffset;
  for (let index = 0; index < totalEntries; index += 1) {
    if (zipBytes.readUInt32LE(cursor) !== 0x02_01_4b_50) {
      throw new Error("Invalid ZIP archive: corrupt central directory header");
    }
    const compressionMethod = zipBytes.readUInt16LE(cursor + 10);
    const compressedSize = zipBytes.readUInt32LE(cursor + 20);
    const nameLen = zipBytes.readUInt16LE(cursor + 28);
    const extraLen = zipBytes.readUInt16LE(cursor + 30);
    const commentLen = zipBytes.readUInt16LE(cursor + 32);
    const localHeaderOffset = zipBytes.readUInt32LE(cursor + 42);
    const entryName = zipBytes
      .subarray(cursor + 46, cursor + 46 + nameLen)
      .toString("utf8");
    cursor += 46 + nameLen + extraLen + commentLen;

    const target = assertSafeTarget(resolvedDest, entryName);
    if (entryName.endsWith("/")) {
      await mkdir(target, { recursive: true });
      continue;
    }

    const data = decodeZipPayload({
      zipBytes,
      localHeaderOffset,
      compressedSize,
      compressionMethod,
      entryName,
    });
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, data);
  }
}

async function patchUbolCookieNotices(loadDir: string): Promise<void> {
  const detailsPath = path.join(loadDir, "rulesets", "ruleset-details.json");
  const details = RulesetDetailsSchema.parse(
    JSON.parse(await readFile(detailsPath, "utf8")),
  );
  let matched = false;
  for (const ruleset of details) {
    if (ruleset.id === "annoyances-cookies") {
      ruleset.enabled = true;
      matched = true;
    }
  }
  if (!matched) {
    throw new Error("uBOL ruleset-details.json missing annoyances-cookies");
  }
  await writeFile(detailsPath, `${JSON.stringify(details, null, 1)}\n`, "utf8");

  const manifestPath = path.join(loadDir, "manifest.json");
  const manifest = UbolManifestSchema.parse(
    JSON.parse(await readFile(manifestPath, "utf8")),
  );
  let manifestMatched = false;
  for (const resource of manifest.declarative_net_request?.rule_resources ??
    []) {
    if (resource.id === "annoyances-cookies") {
      resource.enabled = true;
      manifestMatched = true;
    }
  }
  if (!manifestMatched) {
    throw new Error("uBOL manifest.json missing annoyances-cookies");
  }
  await writeFile(
    manifestPath,
    `${JSON.stringify(manifest, null, 2)}\n`,
    "utf8",
  );

  const modePath = path.join(loadDir, "js", "mode-manager.js");
  let source = await readFile(modePath, "utf8");
  if (source.includes(FILTERING_MODE_STOCK)) {
    source = source.replace(FILTERING_MODE_STOCK, FILTERING_MODE_COMPLETE);
  } else if (!source.includes(FILTERING_MODE_COMPLETE)) {
    throw new Error("uBOL mode-manager.js filtering-mode block not found");
  }
  await writeFile(modePath, source, "utf8");
}

async function patchAntiCaptchaKey(
  loadDir: string,
  apiKey: string,
): Promise<void> {
  if (/['\\\r\n]/u.test(apiKey)) {
    throw new Error(
      "AntiCaptcha API key contains characters that cannot be single-quoted",
    );
  }
  const configPath = path.join(loadDir, "js", "config_ac_api_key.js");
  const source = await readFile(configPath, "utf8");
  const marker = source.indexOf(KEY_PATTERN_PREFIX);
  if (marker === -1) {
    throw new Error("AntiCaptcha config missing antiCapthaPredefinedApiKey");
  }
  const end = source.indexOf("';", marker);
  if (end === -1) {
    throw new Error("AntiCaptcha config key is not a single-quoted string");
  }
  const updated = `${source.slice(0, marker + KEY_PATTERN_PREFIX.length)}${apiKey}${source.slice(end)}`;
  await writeFile(configPath, updated, "utf8");
}

async function readVersionStamps(
  stampPath: string,
): Promise<Record<string, string>> {
  if (!(await fileExists(stampPath))) return {};
  try {
    return VersionStampsSchema.parse(
      JSON.parse(await readFile(stampPath, "utf8")),
    );
  } catch {
    return {};
  }
}

export type ExtensionFetcher = (
  url: string,
  init?: RequestInit,
) => Promise<Response>;

async function downloadAndVerifyExtension(
  entry: ExtensionManifestEntry,
  fetcher: ExtensionFetcher,
): Promise<Buffer> {
  const response = await fetcher(entry.url, {
    headers: { "user-agent": "shepherdjerred-browser-extension-installer" },
    signal: AbortSignal.timeout(120_000),
  });
  if (!response.ok) {
    throw new Error(
      `Failed to download extension ${entry.id} (${String(response.status)})`,
    );
  }
  const bytes = Buffer.from(await response.arrayBuffer());
  const digest = createHash("sha256").update(bytes).digest("hex");
  if (digest !== entry.sha256) {
    throw new Error(
      `SHA-256 mismatch for extension ${entry.id}: expected ${entry.sha256}, got ${digest}`,
    );
  }
  return bytes;
}

export async function installExtensionsFromManifest(options: {
  readonly extensionsRoot: string;
  readonly manifest: ExtensionManifest;
  readonly antiCaptchaApiKey?: string | undefined;
  readonly requireAntiCaptchaKey?: boolean | undefined;
  readonly fetchImpl?: ExtensionFetcher | undefined;
}): Promise<ExtensionStatus[]> {
  const fetcher: ExtensionFetcher =
    options.fetchImpl ?? ((url, init) => fetch(url, init));
  await mkdir(options.extensionsRoot, { recursive: true });
  const versionStampPath = path.join(options.extensionsRoot, ".versions.json");
  const stamps = await readVersionStamps(versionStampPath);

  for (const entry of options.manifest.extensions) {
    const extractDir = path.join(options.extensionsRoot, entry.id);
    const loadDir = resolveExtensionLoadDir(options.extensionsRoot, entry);
    const expectedStamp = `${entry.version}:${entry.sha256}`;
    const alreadyCurrent =
      stamps[entry.id] === expectedStamp &&
      (await fileExists(path.join(loadDir, "manifest.json")));

    if (!alreadyCurrent) {
      const bytes = await downloadAndVerifyExtension(entry, fetcher);
      await extractZipBuffer(bytes, extractDir);
      if (entry.patch === "ubol-cookie-notices-complete") {
        await patchUbolCookieNotices(loadDir);
      }
      stamps[entry.id] = expectedStamp;
    }

    if (entry.patch === "anticaptcha-api-key") {
      const key = options.antiCaptchaApiKey?.trim() ?? "";
      if (key.length > 0) {
        await patchAntiCaptchaKey(loadDir, key);
      } else if (options.requireAntiCaptchaKey === true) {
        throw new Error(
          "ANTI_CAPTCHA_API_KEY is required when requireAntiCaptchaKey is enabled",
        );
      }
    }
  }

  await writeFile(
    versionStampPath,
    `${JSON.stringify(stamps, null, 2)}\n`,
    "utf8",
  );
  return inspectInstalledExtensions(options.extensionsRoot, options.manifest);
}
