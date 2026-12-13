import react from "@vitejs/plugin-react";
import { themeCatalog } from "@shepherdjerred/storm-theme";
import { defineConfig } from "vite";

const theme = themeCatalog.themes.find((entry) => entry.id === "normal");
if (theme === undefined) throw new Error("Missing default Storm theme");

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

export default defineConfig({
  plugins: [
    {
      name: "storm-account-theme",
      enforce: "pre",
      transform(code, id) {
        if (!id.endsWith("/account.css")) return null;
        return (
          `:root { ${themeVariables(theme.palettes.light)} }\n` +
          `@media (prefers-color-scheme: dark) { :root { ${themeVariables(theme.palettes.dark)} } }\n` +
          code
        );
      },
    },
    react(),
  ],
  build: { outDir: "dist/client", emptyOutDir: true },
});
