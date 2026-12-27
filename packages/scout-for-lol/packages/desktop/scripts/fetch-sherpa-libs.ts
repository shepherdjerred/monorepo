// Downloads the pinned sherpa-onnx static-library archives into
// target/sherpa-onnx-archives and checks each SHA-256 against
// sherpa-onnx-libs.json. sherpa-onnx-sys would otherwise download its native
// library at build time with no integrity check; release builds set
// SHERPA_ONNX_ARCHIVE_DIR to this directory so it copies the verified archive
// instead (see package-release.ts and the README's "Release builds").
//   bun scripts/fetch-sherpa-libs.ts [destination]
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { download, sha256 } from "./verified-download.ts";

const SherpaPinsSchema = z.object({
  version: z.string(),
  baseUrl: z.string(),
  archives: z.record(z.string(), z.string()),
});

const root = fileURLToPath(new URL("..", import.meta.url));
const pins = SherpaPinsSchema.parse(
  JSON.parse(await readFile(path.join(root, "sherpa-onnx-libs.json"), "utf8")),
);
const destination =
  process.argv[2] ?? path.join(root, "target/sherpa-onnx-archives");

await mkdir(destination, { recursive: true });
for (const [name, expected] of Object.entries(pins.archives)) {
  const archivePath = path.join(destination, name);
  const cached = await readFile(archivePath).catch(() => null);
  if (cached !== null && sha256(cached) === expected) {
    continue;
  }
  const bytes = await download(`${pins.baseUrl}/${name}`, expected);
  await writeFile(`${archivePath}.partial`, bytes);
  await rename(`${archivePath}.partial`, archivePath);
}
console.log(`sherpa-onnx ${pins.version} archives verified in ${destination}`);
