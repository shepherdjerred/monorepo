import react from "@vitejs/plugin-react";
import { themeCatalog } from "@shepherdjerred/storm-theme";
import { defineConfig, type Plugin } from "vite";
import {
  fillPalette,
  renderAccountChrome,
} from "./src/next/frame/account-chrome.ts";

function themeVariables(
  palette: (typeof themeCatalog.themes)[number]["palettes"]["light"],
): string {
  return Object.entries(palette)
    .map(
      ([name, color]) =>
        `--storm-${name.replaceAll(/[A-Z]/gu, (letter) => `-${letter.toLowerCase()}`)}: ${color};`,
    )
    .join("\n");
}

/** The current client's fixed colours. */
function normalPalette(): string {
  const theme = themeCatalog.themes.find((entry) => entry.id === "normal");
  if (theme === undefined) throw new Error("Missing default Storm theme");
  return (
    `:root { ${themeVariables(theme.palettes.light)} }\n` +
    `@media (prefers-color-scheme: dark) { :root { ${themeVariables(theme.palettes.dark)} } }\n`
  );
}

/**
 * Two pages share one origin: index.html is the current client and next.html
 * the redesigned one.
 */
function stormPages(): Plugin {
  return {
    name: "storm-account-pages",
    enforce: "pre",
    transform(code, id) {
      if (/\/next\/styles\/palettes?\.css$/u.test(id))
        return fillPalette(code, new Date());
      return id.endsWith("/account.css") ? normalPalette() + code : null;
    },
    transformIndexHtml: {
      order: "pre",
      handler: (html, { path }) =>
        /\/(?:next|page)\.html$/u.test(path)
          ? renderAccountChrome(html, new Date())
          : html,
    },
  };
}

export default defineConfig({
  plugins: [stormPages(), react()],
  build: {
    outDir: "dist/client",
    emptyOutDir: true,
    // Browsers with light-dark(): for older ones the build rewrites it into unset variables.
    cssTarget: ["chrome123", "edge123", "firefox120", "safari17.5", "ios17.5"],
    rolldownOptions: { input: ["index.html", "next.html", "page.html"] },
  },
});
