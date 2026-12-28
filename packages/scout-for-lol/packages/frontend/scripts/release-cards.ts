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

/** Both builds use the same checkout and template. Only raw PNGs cross the
 * boundary. Each build still checks the URL and verifies its own compression. */
export function releaseCards(
  directory: string | undefined,
  flavor: string | undefined,
) {
  if (directory === undefined) return {};
  if (!path.isAbsolute(directory) || (flavor !== "prod" && flavor !== "beta"))
    throw new Error("Invalid Scout release card scratch directory or flavor");
  const resources = new WeakMap<IntegrationOptions, string>();
  return {
    renderPng: async (
      details: PageDetails,
      draw: () => Promise<Uint8Array>,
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
        const png = await draw();
        await writeFile(file, Buffer.concat([digest(png, key), png]), {
          flag: "wx",
        });
        return png;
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
      if (saved === undefined) return draw();
      const png = saved.subarray(32);
      if (png.length === 0 || !saved.subarray(0, 32).equals(digest(png, key)))
        throw new Error(`Corrupt Scout release card for ${details.image}`);
      return png;
    },
  };
}
