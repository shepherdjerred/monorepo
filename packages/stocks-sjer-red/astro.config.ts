import { readFile } from "node:fs/promises";
import { env } from "node:process";
import { defineConfig } from "astro/config";
import { z } from "astro/zod";
import tailwindcss from "@tailwindcss/vite";

const analyticsFile = new URL(
  "../../config/analytics-sites.json",
  import.meta.url,
);
const analyticsRegistry = z
  .object({ projectToken: z.string().min(1) })
  .parse(JSON.parse(await readFile(analyticsFile, "utf8")));

const releaseDefine =
  (env["TURBO_HASH"] ?? "") === ""
    ? {}
    : {
        "import.meta.env.PUBLIC_BUGSINK_RELEASE": JSON.stringify(
          `stocks-sjer-red@turbo:${env["TURBO_HASH"] ?? ""}`,
        ),
      };

export default defineConfig({
  compressHTML: true,
  site: "https://stocks.sjer.red",
  prefetch: true,
  vite: {
    define: {
      "import.meta.env.PUBLIC_ANALYTICS_PROJECT_TOKEN": JSON.stringify(
        analyticsRegistry.projectToken,
      ),
      ...releaseDefine,
    },
    plugins: [tailwindcss()],
    resolve: {
      tsconfigPaths: true,
    },
  },
});
