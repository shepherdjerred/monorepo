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
    },
    plugins: [tailwindcss()],
    resolve: {
      tsconfigPaths: true,
    },
  },
});
