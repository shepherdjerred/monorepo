import { readdir } from "node:fs/promises";
import path from "node:path";
import { deflateRawSync } from "node:zlib";
import { z } from "zod";
import packageJson from "#pkg" with { type: "json" };
import { buildExtension } from "./build-extension.ts";
import { crc32 } from "./generate-icons.ts";

const PACKAGE_ROOT = path.resolve(import.meta.dir, "..");
const DIST_DIR = path.join(PACKAGE_ROOT, "dist");

const ZIP_LOCAL_SIG = 0x04_03_4b_50;
const ZIP_CENTRAL_SIG = 0x02_01_4b_50;
const ZIP_EOCD_SIG = 0x06_05_4b_50;
const ZIP_UTF8_FLAG = 2048;
const ZIP_FIXED_DATE = 33;

const ManifestValidationSchema = z.object({
  manifest_version: z.literal(3),
  name: z.string().min(1),
  version: z.string().min(1),
  icons: z.record(z.string(), z.string()),
  action: z.object({ default_popup: z.string() }),
  options_page: z.string(),
  background: z.object({
    service_worker: z.string(),
    type: z.literal("module"),
  }),
  host_permissions: z.array(z.string()),
  content_scripts: z.array(
    z.object({
      matches: z.array(z.string()),
      js: z.array(z.string()),
    }),
  ),
});

async function collectFiles(
  rootDir: string,
  relPrefix = "",
): Promise<string[]> {
  const entries = await readdir(path.join(rootDir, relPrefix), {
    withFileTypes: true,
  });
  const results: string[] = [];
  for (const entry of entries.toSorted((a, b) =>
    a.name.localeCompare(b.name),
  )) {
    const rel =
      relPrefix.length === 0 ? entry.name : `${relPrefix}/${entry.name}`;
    if (entry.isDirectory()) {
      results.push(...(await collectFiles(rootDir, rel)));
    } else if (entry.isFile() && !rel.endsWith(".zip")) {
      results.push(rel);
    }
  }
  return results;
}

/**
 * Pure TypeScript ZIP builder (DEFLATE) so CWS packaging runs identically
 * across Windows, macOS, and Linux CI without external `zip` binaries.
 */
function buildZipArchive(
  entries: readonly { readonly name: string; readonly data: Uint8Array }[],
): Uint8Array {
  const encoder = new TextEncoder();
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = encoder.encode(entry.name);
    const compressed = new Uint8Array(deflateRawSync(entry.data, { level: 9 }));
    const crc = crc32(entry.data);
    const uncompressedSize = entry.data.byteLength;
    const compressedSize = compressed.byteLength;

    const localHeader = new Uint8Array(30 + nameBytes.byteLength);
    const lv = new DataView(localHeader.buffer);
    lv.setUint32(0, ZIP_LOCAL_SIG, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, ZIP_UTF8_FLAG, true);
    lv.setUint16(8, 8, true);
    lv.setUint16(10, 0, true);
    lv.setUint16(12, ZIP_FIXED_DATE, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, compressedSize, true);
    lv.setUint32(22, uncompressedSize, true);
    lv.setUint16(26, nameBytes.byteLength, true);
    lv.setUint16(28, 0, true);
    localHeader.set(nameBytes, 30);

    localParts.push(localHeader, compressed);

    const centralHeader = new Uint8Array(46 + nameBytes.byteLength);
    const cv = new DataView(centralHeader.buffer);
    cv.setUint32(0, ZIP_CENTRAL_SIG, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, ZIP_UTF8_FLAG, true);
    cv.setUint16(10, 8, true);
    cv.setUint16(12, 0, true);
    cv.setUint16(14, ZIP_FIXED_DATE, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, compressedSize, true);
    cv.setUint32(24, uncompressedSize, true);
    cv.setUint16(28, nameBytes.byteLength, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);
    centralHeader.set(nameBytes, 46);

    centralParts.push(centralHeader);
    offset += localHeader.byteLength + compressed.byteLength;
  }

  const centralSize = centralParts.reduce((s, p) => s + p.byteLength, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, ZIP_EOCD_SIG, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  const all = [...localParts, ...centralParts, eocd];
  const total = all.reduce((s, p) => s + p.byteLength, 0);
  const archive = new Uint8Array(total);
  let pos = 0;
  for (const part of all) {
    archive.set(part, pos);
    pos += part.byteLength;
  }
  return archive;
}

async function verifyDistForCws(files: readonly string[]): Promise<void> {
  const fileSet = new Set(files);
  const manifestRaw: unknown = await Bun.file(
    path.join(DIST_DIR, "manifest.json"),
  ).json();
  const manifest = ManifestValidationSchema.parse(manifestRaw);

  for (const pattern of manifest.host_permissions) {
    if (
      pattern === "<all_urls>" ||
      pattern === "https://*/*" ||
      pattern === "*://*/*"
    ) {
      throw new Error(
        `CWS policy check failed: broad host_permission "${pattern}" is forbidden`,
      );
    }
  }

  const requiredFiles = [
    manifest.action.default_popup,
    manifest.options_page,
    manifest.background.service_worker,
    "overlay.js",
    ...Object.values(manifest.icons),
    ...manifest.content_scripts.flatMap((cs) => cs.js),
  ];

  for (const rel of requiredFiles) {
    if (!fileSet.has(rel)) {
      throw new Error(`Missing built extension asset: ${rel}`);
    }
  }

  for (const rel of files.filter((f) => f.endsWith(".html"))) {
    const html = await Bun.file(path.join(DIST_DIR, rel)).text();
    if (/src=["']https?:\/\//iu.test(html)) {
      throw new Error(`Remote script/asset URL detected in ${rel}`);
    }
  }
}

export async function packCwsZip(): Promise<string> {
  await buildExtension();
  const files = await collectFiles(DIST_DIR);
  await verifyDistForCws(files);

  const entries = await Promise.all(
    files.map(async (rel) => ({
      name: rel,
      data: new Uint8Array(
        await Bun.file(path.join(DIST_DIR, rel)).arrayBuffer(),
      ),
    })),
  );

  const zipBytes = buildZipArchive(entries);
  const zipPath = path.join(
    DIST_DIR,
    `browser-feedback-v${packageJson.version}.zip`,
  );
  await Bun.write(zipPath, zipBytes);
  return zipPath;
}

if (import.meta.main) {
  const zipPath = await packCwsZip();
  const sizeKb = (Bun.file(zipPath).size / 1024).toFixed(1);
  process.stdout.write(`Packaged CWS archive (${sizeKb} KiB): ${zipPath}\n`);
}
