import { readFileSync } from "node:fs";
import sitemap from "@astrojs/sitemap";
import { defineConfig, fontProviders } from "astro/config";
import discordInvites from "../the-storm/promotion/discord-invites.json" with { type: "json" };
import { server } from "./src/items/the-storm/server.ts";

// The Storm page repeats facts that live in other packages without a shared
// data file. Fail the build when a source moves on without the page.
function requireInSource(path: string, needle: string, what: string) {
  const source = readFileSync(new URL(path, import.meta.url), "utf8");
  if (!source.includes(needle))
    throw new Error(`${what} (${needle}) no longer matches ${path}`);
}
requireInSource(
  "../the-storm/server/Dockerfile",
  `VERSION=${server.java.serverVersion} `,
  "The Storm Java version",
);
const surfaceInvites = [
  server.discord.landing,
  server.discord.about,
  discordInvites.surfaces.docs.url,
];
for (const url of surfaceInvites) {
  if (!/^https:\/\/discord\.gg\/[a-z0-9-]+$/iu.test(url))
    throw new Error(`Invalid The Storm Discord invite URL: ${url}`);
}
if (new Set(surfaceInvites).size !== surfaceInvites.length)
  throw new Error("The Storm web surfaces must use distinct Discord invites");
requireInSource(
  "../ts-mc-docs/astro.config.ts",
  "discordInvites.surfaces.docs.url",
  "The Storm docs Discord invite wiring",
);
requireInSource(
  "../ts-mc-docs/src/content/docs/discord.md",
  discordInvites.surfaces.docs.url,
  "The Storm docs Discord invite link",
);

for (const dns of [
  server.bedrockConnect.switchXboxDns,
  server.bedrockConnect.playStationDns,
]) {
  requireInSource(
    "../ts-mc-docs/src/content/docs/join.md",
    dns,
    "BedrockConnect DNS",
  );
}

const EXCLUDED_SITEMAP_PATHS = new Set([
  "/",
  "/404/",
  "/404",
  "/the-storm/about/",
  "/the-storm/about",
]);

export default defineConfig({
  vite: {
    define: process.env["TURBO_HASH"]
      ? {
          "import.meta.env.PUBLIC_BUGSINK_RELEASE": JSON.stringify(
            `landing-pages@turbo:${process.env["TURBO_HASH"]}`,
          ),
        }
      : {},
  },
  devToolbar: { enabled: false },
  output: "static",
  site: "https://public.ts-mc.net",
  trailingSlash: "always",
  integrations: [
    sitemap({
      filter: (page) => !EXCLUDED_SITEMAP_PATHS.has(new URL(page).pathname),
    }),
  ],
  // Pages are small; inline styles save the only render-blocking request.
  build: { format: "directory", inlineStylesheets: "always" },
  // Fonts come from the installed Fontsource files, so the build stays
  // offline. Astro preloads them and emits metric-matched fallbacks, so the
  // swap from the fallback face does not shift the layout.
  fonts: [
    {
      provider: fontProviders.local(),
      name: "Outfit",
      cssVariable: "--font-outfit",
      fallbacks: ["sans-serif"],
      options: {
        variants: [
          {
            src: [
              "@fontsource-variable/outfit/files/outfit-latin-wght-normal.woff2",
            ],
            weight: "100 900",
            style: "normal",
          },
        ],
      },
    },
    {
      provider: fontProviders.local(),
      name: "Lora",
      cssVariable: "--font-lora",
      fallbacks: ["serif"],
      options: {
        variants: [
          {
            src: [
              "@fontsource-variable/lora/files/lora-latin-wght-italic.woff2",
            ],
            weight: "400 700",
            style: "italic",
          },
        ],
      },
    },
  ],
});
