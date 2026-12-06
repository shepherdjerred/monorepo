// @ts-check
import { defineConfig } from "astro/config";
import sitemap from "@astrojs/sitemap";
import icon from "astro-icon";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  site: "https://cross-compilers.sjer.red",
  compressHTML: true,
  integrations: [icon(), sitemap()],
  vite: {
    plugins: [tailwindcss()],
  },
});
