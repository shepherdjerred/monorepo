// @ts-check
import { readFileSync } from "node:fs";
import { defineConfig } from "astro/config";
import sitemap from "@astrojs/sitemap";
import icon from "astro-icon";
import tailwindcss from "@tailwindcss/vite";

const analyticsRegistry = JSON.parse(
  readFileSync(
    new URL("../../config/analytics-sites.json", import.meta.url),
    "utf8",
  ),
);

// Turbo's content hash of this build, as on the other static sites. A build
// outside Turbo has no release.
const turboHash = process.env["TURBO_HASH"] ?? "";

export default defineConfig({
  site: "https://cross-compilers.sjer.red",
  compressHTML: true,
  integrations: [icon(), sitemap()],
  vite: {
    define: {
      "import.meta.env.PUBLIC_ANALYTICS_PROJECT_TOKEN": JSON.stringify(
        analyticsRegistry.projectToken,
      ),
      ...(turboHash === ""
        ? {}
        : {
            "import.meta.env.PUBLIC_BUGSINK_RELEASE": JSON.stringify(
              `cross-compilers@turbo:${turboHash}`,
            ),
          }),
    },
    plugins: [tailwindcss()],
  },
});
