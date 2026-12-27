import { readFile } from "node:fs/promises";
import { env } from "node:process";
import sitemap from "@astrojs/sitemap";
import { defineConfig, fontProviders } from "astro/config";
import { z } from "astro/zod";
import { serverFacts } from "./src/items/the-storm/server-facts.ts";

const analyticsRegistry = z
  .object({ projectToken: z.string().min(1) })
  .parse(
    JSON.parse(
      await readFile(
        new URL("../../config/analytics-sites.json", import.meta.url),
        "utf8",
      ),
    ),
  );

const forum = z
  .object({
    minecraft: z.object({
      connections: z.object({
        java: z.object({ address: z.string().min(1) }),
        bedrock: z.object({
          host: z.string().min(1),
          port: z.number().int().positive(),
        }),
      }),
    }),
  })
  .parse(
    JSON.parse(
      await readFile(
        new URL("../storm-forum/config/forum.json", import.meta.url),
        "utf8",
      ),
    ),
  );

const discordInvites = z
  .object({
    surfaces: z.object({
      "landing-paid": z.object({ url: z.string().min(1) }),
      "join-page": z.object({ url: z.string().min(1) }),
      docs: z.object({ url: z.string().min(1) }),
    }),
  })
  .parse(
    JSON.parse(
      await readFile(
        new URL("../the-storm/promotion/discord-invites.json", import.meta.url),
        "utf8",
      ),
    ),
  );

// The Storm page repeats facts that live in other packages without a shared
// data file. Fail the build when a source moves on without the page.
async function requireInSource(path: string, needle: string, what: string) {
  const source = await readFile(new URL(path, import.meta.url), "utf8");
  if (!source.includes(needle))
    throw new Error(`${what} (${needle}) no longer matches ${path}`);
}
await requireInSource(
  "../the-storm/server/Dockerfile",
  `VERSION=${serverFacts.java.serverVersion} `,
  "The Storm Java version",
);
const surfaceInvites = [
  discordInvites.surfaces["landing-paid"].url,
  discordInvites.surfaces["join-page"].url,
  discordInvites.surfaces.docs.url,
];
for (const url of surfaceInvites) {
  if (!/^https:\/\/discord\.gg\/[a-z0-9-]+$/iu.test(url))
    throw new Error(`Invalid The Storm Discord invite URL: ${url}`);
}
if (new Set(surfaceInvites).size !== surfaceInvites.length)
  throw new Error("The Storm web surfaces must use distinct Discord invites");
await requireInSource(
  "../ts-mc-docs/astro.config.ts",
  "discordInvites.surfaces.docs.url",
  "The Storm docs Discord invite wiring",
);
await requireInSource(
  "../ts-mc-docs/src/content/docs/discord.md",
  discordInvites.surfaces.docs.url,
  "The Storm docs Discord invite link",
);

for (const dns of [
  serverFacts.bedrockConnect.switchXboxDns,
  serverFacts.bedrockConnect.playStationDns,
]) {
  await requireInSource(
    "../ts-mc-docs/src/content/docs/join.md",
    dns,
    "BedrockConnect DNS",
  );
}

const turboHash = env["TURBO_HASH"] ?? "";

const EXCLUDED_SITEMAP_PATHS = new Set([
  "/",
  "/404/",
  "/404",
  "/the-storm/about/",
  "/the-storm/about",
]);

export default defineConfig({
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
  vite: {
    define: {
      ...(turboHash === ""
        ? {}
        : {
            "import.meta.env.PUBLIC_BUGSINK_RELEASE": JSON.stringify(
              `landing-pages@turbo:${turboHash}`,
            ),
          }),
      "import.meta.env.PUBLIC_ANALYTICS_PROJECT_TOKEN": JSON.stringify(
        analyticsRegistry.projectToken,
      ),
      "import.meta.env.THE_STORM_JAVA_ADDRESS": JSON.stringify(
        forum.minecraft.connections.java.address,
      ),
      "import.meta.env.THE_STORM_BEDROCK_HOST": JSON.stringify(
        forum.minecraft.connections.bedrock.host,
      ),
      "import.meta.env.THE_STORM_BEDROCK_PORT": JSON.stringify(
        String(forum.minecraft.connections.bedrock.port),
      ),
      "import.meta.env.THE_STORM_DISCORD_LANDING": JSON.stringify(
        discordInvites.surfaces["landing-paid"].url,
      ),
      "import.meta.env.THE_STORM_DISCORD_ABOUT": JSON.stringify(
        discordInvites.surfaces["join-page"].url,
      ),
    },
  },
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
