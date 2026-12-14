import { readFileSync } from "node:fs";
import { defineConfig } from "astro/config";
import { z } from "astro/zod";
import sitemap from "@astrojs/sitemap";
import icon from "astro-icon";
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
  site: "https://cook.sjer.red",
  compressHTML: true,
  integrations: [icon(), sitemap()],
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
              `cook@turbo:${process.env["TURBO_HASH"]}`,
            ),
          }),
    },
    plugins: [tailwindcss()],
  },
});
