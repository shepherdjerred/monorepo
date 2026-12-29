import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { IntegrationOptions, PageDetails } from "astro-opengraph-images";

function digest(bytes: Uint8Array, key = "") {
  return createHash("sha256").update(key).update(bytes).digest();
}

function renderingInputs(options: IntegrationOptions) {
  const { fonts, loadAdditionalAsset, ...settings } = options;
  if (loadAdditionalAsset !== undefined)
    throw new Error("Release cards require a fixed set of local assets");
  return JSON.stringify({
    settings,
    fonts: fonts.map(({ data, ...font }) => ({
      ...font,
      digest: digest(
        data instanceof ArrayBuffer ? new Uint8Array(data) : data,
      ).toString("hex"),
    })),
  });
}

/** Only a single release pair can exchange records. Bind every byte,
 * including the proof of the original pixels, to the complete render input. */
export function releaseCards(
  directory: string | undefined,
  flavor: string | undefined,
) {
  if (directory === undefined) return {};
  if (!path.isAbsolute(directory) || (flavor !== "prod" && flavor !== "beta"))
    throw new Error("Invalid Scout release card scratch directory or flavor");
  const resources = new WeakMap<IntegrationOptions, string>();
  return {
    getOrDraw: async (
      details: PageDetails,
      draw: () => Promise<Buffer>,
      options: IntegrationOptions,
    ) => {
      const inputs = resources.get(options) ?? renderingInputs(options);
      resources.set(options, inputs);
      const key = createHash("sha256")
        .update(inputs)
        .update(JSON.stringify(details))
        .digest("hex");
      const file = path.join(directory, key);
      if (flavor === "prod") {
        const record = await draw();
        await writeFile(file, Buffer.concat([digest(record, key), record]), {
          flag: "wx",
        });
        return { record, reused: false };
      }
      // A beta-only page or changed input has no production rendering.
      const saved = await readFile(file).catch((error: unknown) => {
        if (
          error instanceof Error &&
          "code" in error &&
          error.code === "ENOENT"
        )
          return;
        throw error;
      });
      if (saved === undefined) return { record: await draw(), reused: false };
      const record = saved.subarray(32);
      if (
        record.length === 0 ||
        !saved.subarray(0, 32).equals(digest(record, key))
      )
        throw new Error(`Corrupt Scout release card for ${details.image}`);
      return { record, reused: true };
    },
  };
}
