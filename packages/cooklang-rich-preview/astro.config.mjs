// @ts-check
import { defineConfig } from "astro/config";
import sitemap from "@astrojs/sitemap";
import icon from "astro-icon";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  site: "https://cook.sjer.red",
  compressHTML: true,
  integrations: [icon(), sitemap()],
  vite: {
    define: process.env["TURBO_HASH"]
      ? {
          "import.meta.env.PUBLIC_BUGSINK_RELEASE": JSON.stringify(
            `cook@turbo:${process.env["TURBO_HASH"]}`,
          ),
        }
      : {},
    plugins: [tailwindcss()],
  },
});
