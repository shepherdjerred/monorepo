import { defineConfig } from "astro/config";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  compressHTML: true,
  site: "https://stocks.sjer.red",
  prefetch: true,
  vite: {
    define: process.env["TURBO_HASH"]
      ? {
          "import.meta.env.PUBLIC_BUGSINK_RELEASE": JSON.stringify(
            `stocks-sjer-red@turbo:${process.env["TURBO_HASH"]}`,
          ),
        }
      : {},
    plugins: [tailwindcss()],
    resolve: {
      tsconfigPaths: true,
    },
  },
});
