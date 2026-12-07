import { readFileSync } from "node:fs";
import { defineConfig } from "astro/config";
import { z } from "astro/zod";
import tailwindcss from "@tailwindcss/vite";

const analyticsRegistry = z
  .object({ projectToken: z.string().min(1) })
  .parse(
    JSON.parse(
      readFileSync(
        new URL("../../config/analytics-sites.json", import.meta.url),
        "utf8",
      ),
    ),
  );

export default defineConfig({
  compressHTML: true,
  site: "https://stocks.sjer.red",
  prefetch: true,
  vite: {
    define: {
      "import.meta.env.PUBLIC_ANALYTICS_PROJECT_TOKEN": JSON.stringify(
        analyticsRegistry.projectToken,
      ),
      ...(process.env["TURBO_HASH"] === undefined ||
      process.env["TURBO_HASH"] === ""
        ? {}
        : {
            "import.meta.env.PUBLIC_BUGSINK_RELEASE": JSON.stringify(
              `stocks-sjer-red@turbo:${process.env["TURBO_HASH"]}`,
            ),
          }),
    },
    plugins: [tailwindcss()],
    resolve: {
      tsconfigPaths: true,
    },
  },
});
