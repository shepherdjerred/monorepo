import { z } from "zod";
import { readRequiredHandoff } from "../../lib/ci/ci-handoff.ts";

const Digests = z.record(
  z.string().regex(/^shepherdjerred\/[a-z0-9][a-z0-9_-]*$/u),
  z.string().regex(/^sha256:[a-f0-9]{64}$/u),
);

/** Exact fresh candidates; retained images are not rebuilt by this pipeline. */
export function imageScanReferences(raw: string): string[] {
  const images = Digests.parse(JSON.parse(raw));
  return Object.entries(images)
    .map(([name, digest]) => `docker.io/${name}@${digest}`)
    .sort();
}

if (import.meta.main) {
  const images = imageScanReferences(
    await readRequiredHandoff("delivery-image-digests"),
  );
  await Bun.write(
    ".ci-image-scan-references",
    images.length === 0 ? "" : `${images.join("\n")}\n`,
  );
  console.log(
    `Prepared ${String(images.length)} freshly published image(s) for OS vulnerability scanning`,
  );
}
