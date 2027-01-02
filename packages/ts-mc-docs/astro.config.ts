import sitemap from "@astrojs/sitemap";
import starlight from "@astrojs/starlight";
import { defineConfig } from "astro/config";
import { z } from "astro/zod";
import { readFile, writeFile } from "node:fs/promises";
import { env } from "node:process";
import { resolveTheme } from "@shepherdjerred/storm-theme";
import { renderCard } from "@shepherdjerred/storm-theme/render";
import { createAstroCacheDir } from "./src/astro-cache.mjs";

const nav = (label: string, link: string): { label: string; link: string } => ({
  label,
  link,
});

const readJson = async (relPath: string): Promise<unknown> =>
  JSON.parse(await readFile(new URL(relPath, import.meta.url), "utf8"));

const discordInvites = z
  .object({
    surfaces: z.object({ docs: z.object({ url: z.string().min(1) }) }),
  })
  .parse(await readJson("../the-storm/promotion/discord-invites.json"));

const analyticsRegistry = z
  .object({ projectToken: z.string().min(1) })
  .parse(await readJson("../../config/analytics-sites.json"));

const forumReleases = z
  .object({
    schemaVersion: z.literal(1),
    releases: z.array(z.looseObject({ stage: z.enum(["beta", "prod"]) })),
  })
  .strict()
  .parse(
    await readJson(
      "../homelab/src/cdk8s/src/resources/storm-forum/releases.json",
    ),
  ).releases;
const productionForumActive = forumReleases.some(
  (release) => release.stage === "prod",
);
const brandRevisionRaw = await readFile(
  new URL("../storm-theme/assets/brand/revision.txt", import.meta.url),
  "utf8",
);
const brandRevision = brandRevisionRaw.trim();
const turboHash = env["TURBO_HASH"] ?? "";

export default defineConfig({
  // Starlight 0.43 stopped forcing `:where()` scoping; keep the specificity
  // these overrides and custom styles were written against.
  scopedStyleStrategy: "where",
  vite: {
    cacheDir: createAstroCacheDir(),
    server: { strictPort: true },
    define: {
      "import.meta.env.PUBLIC_STORM_FORUM_PRODUCTION_ACTIVE": JSON.stringify(
        productionForumActive,
      ),
      "import.meta.env.PUBLIC_STORM_BRAND_REVISION":
        JSON.stringify(brandRevision),
      ...(turboHash === ""
        ? {}
        : {
            "import.meta.env.PUBLIC_BUGSINK_RELEASE": JSON.stringify(
              `ts-mc-docs@turbo:${turboHash}`,
            ),
          }),
    },
  },
  devToolbar: { enabled: false },
  server: { host: "127.0.0.1", port: 18_797 },
  build: {
    format: "directory",
  },
  redirects: {
    "/survival/safety/": "/survival/pvp/",
    "/survival/day-on-the-storm/": "/survival/shared-world/",
  },
  integrations: [
    {
      name: "storm-static-card",
      hooks: {
        "astro:build:done": async ({ dir }) => {
          await writeFile(
            new URL("storm-card.png", dir),
            await renderCard({
              theme: resolveTheme("auto", true, new Date()),
              title: "The Storm player docs",
              section: "Minecraft Java + Bedrock",
              description:
                "A place to build, explore, and catch up. Server IP: ts-mc.net",
            }),
          );
        },
      },
    },
    sitemap(),
    starlight({
      customCss: [
        "../storm-theme/src/styles.css",
        "../storm-theme/src/site.css",
        "./src/styles/custom.css",
      ],
      components: {
        Head: "./src/components/Head.astro",
        Header: "./src/components/Header.astro",
        ThemeProvider: "./src/components/ThemeProvider.astro",
        ThemeSelect: "./src/components/ThemeSelect.astro",
        PageFrame: "./src/components/PageFrame.astro",
        SkipLink: "./src/components/SkipLink.astro",
        TwoColumnContent: "./src/components/TwoColumnContent.astro",
      },
      description: "Documentation for The Storm Minecraft server.",
      // src/pages/404.astro renders the forum's error page instead.
      disable404Route: true,
      // The forum's "Code:" box (.bbCodeBlock--code). The frame, title strip
      // and orange rail are in src/styles/custom.css.
      expressiveCode: {
        defaultProps: { frame: "code" },
        styleOverrides: {
          borderWidth: "0px",
          codeFontFamily:
            'Monaco, Menlo, Consolas, "Roboto Mono", "Andale Mono", "Ubuntu Mono", monospace',
          codeFontSize: "12px",
          codeLineHeight: "1.4",
          codePaddingBlock: "6px",
          codePaddingInline: "10px",
          uiFontSize: "12px",
        },
        // Starlight's UI colours are theme-level overrides, so the code
        // background has to be replaced at the same level.
        customizeTheme(theme) {
          theme.styleOverrides.frames = {
            ...theme.styleOverrides.frames,
            editorBackground: "var(--storm-content-alt-bg)",
            terminalBackground: "var(--storm-content-alt-bg)",
          };
          return theme;
        },
      },
      favicon: "/storm/brand/favicon.svg",
      head: [
        {
          tag: "script",
          attrs: {
            defer: true,
            src: "https://t.sjer.red/t.js",
            "data-site": "ts-mc-docs",
            "data-token": analyticsRegistry.projectToken,
            "data-ingest": "https://t.sjer.red",
            "data-allowed-hosts": "docs.ts-mc.net",
          },
        },
        {
          tag: "meta",
          attrs: { name: "twitter:card", content: "summary_large_image" },
        },
      ],
      logo: {
        src: "../storm-theme/assets/brand/mark.svg",
        alt: "The Storm",
      },
      pagefind: true,
      sidebar: [
        {
          label: "Start here",
          items: [
            { label: "Welcome", link: "/" },
            { label: "How to join", link: "/join/" },
            { label: "Your first session", link: "/getting-started/" },
            { label: "How to play", link: "/how-to-play/" },
            { label: "Field guides", link: "/field-guides/" },
            { label: "Beginner's luck", link: "/survival/beginners-luck/" },
            { label: "Returning players", link: "/returning/" },
            { label: "About The Storm", link: "/about/" },
          ],
        },
        {
          label: "Survival and worlds",
          collapsed: true,
          items: [
            { label: "Overview", link: "/survival/" },
            { label: "The shared world", link: "/survival/shared-world/" },
            { label: "Spawn", link: "/survival/spawn/" },
            { label: "Worlds", link: "/survival/worlds/" },
            { label: "Skylands", link: "/survival/skylands/" },
            { label: "Travel", link: "/survival/travel/" },
            { label: "PvP and safety", link: "/survival/pvp/" },
            { label: "Graves", link: "/survival/graves/" },
            nav("Vanilla differences", "/survival/vanilla-differences/"),
            { label: "LiveMap", link: "/survival/livemap/" },
            { label: "Transparency", link: "/survival/transparency/" },
            { label: "World downloads", link: "/world_downloads/" },
            {
              label: "Advanced survival",
              collapsed: true,
              items: [
                nav("PvP and combat tags", "/survival/advanced/combat/"),
                nav("Recover a grave", "/survival/advanced/grave-recovery/"),
                nav("Levelled monsters", "/survival/advanced/monsters/"),
                nav(
                  "Skylands travel items",
                  "/survival/advanced/skylands-items/",
                ),
                nav("Travel commands in detail", "/survival/advanced/travel/"),
                nav(
                  "Beginner's luck rules",
                  "/survival/advanced/beginners-luck/",
                ),
                nav(
                  "Teleport to another player",
                  "/survival/advanced/teleport-requests/",
                ),
              ],
            },
          ],
        },
        {
          label: "Homes",
          collapsed: true,
          items: [
            { label: "Camps and towns", link: "/homes/camps-and-towns/" },
            { label: "Locks", link: "/homes/locks/" },
            {
              label: "Managing homes",
              collapsed: true,
              items: [
                { label: "Sharing land", link: "/homes/sharing-land/" },
                { label: "Claim settings", link: "/homes/claim-settings/" },
                { label: "Managing locks", link: "/homes/managing-locks/" },
                { label: "Sharing a camp", link: "/homes/sharing-a-camp/" },
                { label: "Town roles", link: "/homes/town-roles/" },
              ],
            },
          ],
        },
        {
          label: "Trading and everyday life",
          collapsed: true,
          items: [
            { label: "Shops", link: "/trading/shops/" },
            { label: "NPC shops", link: "/trading/npc-shops/" },
            { label: "Crystals", link: "/trading/crystals/" },
            { label: "Deposit banks", link: "/everyday/deposit-banks/" },
            { label: "Sorting", link: "/everyday/sorting/" },
            {
              label: "Advanced trading and storage",
              collapsed: true,
              items: [
                { label: "Managing a shop", link: "/trading/managing-shops/" },
                {
                  label: "Sort and deposit items",
                  link: "/everyday/advanced/storage/",
                },
                {
                  label: "Configure deposit shelves",
                  link: "/everyday/advanced/bank-shelves/",
                },
                {
                  label: "Configure item sorting",
                  link: "/everyday/advanced/sorting-controls/",
                },
                {
                  label: "Renting a market plot",
                  link: "/trading/renting-a-market-plot/",
                },
                {
                  label: "Shop sign examples",
                  link: "/trading/shop-sign-examples/",
                },
              ],
            },
          ],
        },
        {
          label: "Progression",
          collapsed: true,
          items: [
            { label: "Tracks", link: "/progression/tracks/" },
            { label: "Skills", link: "/progression/skills/" },
            { label: "Titles", link: "/progression/titles/" },
            { label: "Spells", link: "/progression/spells/" },
            { label: "Shards", link: "/progression/shards/" },
            { label: "Stargates", link: "/progression/stargates/" },
            { label: "Mechanisms", link: "/progression/mechanisms/" },
            {
              label: "Decorating tools",
              link: "/progression/decorating-tools/",
            },
            {
              label: "Progression reference",
              collapsed: true,
              items: [
                nav("Spell catalogue", "/progression/spell-catalogue/"),
                { label: "Repair equipment", link: "/progression/repair/" },
                nav("Special pistons", "/progression/special-pistons/"),
                {
                  label: "Switches and cooking pots",
                  link: "/progression/switches-and-cooking/",
                },
                {
                  label: "Elevators and moving structures",
                  link: "/progression/moving-structures/",
                },
                nav("Build Stargates", "/progression/build-stargates/"),
                nav("Stargate networks", "/progression/stargate-networks/"),
                {
                  label: "Finding Storm Shards",
                  link: "/progression/finding-shards/",
                },
                {
                  label: "Upgrading with Storm Shards",
                  link: "/progression/shard-upgrades/",
                },
                { label: "Skill guide", link: "/progression/skill-guide/" },
                { label: "Track levels", link: "/progression/track-levels/" },
              ],
            },
          ],
        },
        {
          label: "Adventures and games",
          collapsed: true,
          items: [
            { label: "Quests and NPCs", link: "/adventures/quests-and-npcs/" },
            nav("Skylands landmarks", "/adventures/skylands-landmarks/"),
            { label: "Advancements", link: "/adventures/advancements/" },
            { label: "Event calendar", link: "/calendar/" },
            { label: "Seasonal events", link: "/adventures/seasonal-events/" },
            {
              label: "Quest reference",
              collapsed: true,
              items: [
                {
                  label: "Quest progress",
                  link: "/adventures/quest-progress/",
                },
                {
                  label: "Quest board and discoveries",
                  link: "/adventures/quest-board-and-discoveries/",
                },
                {
                  label: "Daily and weekly quests",
                  link: "/adventures/daily-and-weekly-quests/",
                },
                { label: "Field notes", link: "/adventures/field-notes/" },
              ],
            },
            { label: "Mob Arena", link: "/games/mob-arena/" },
            {
              label: "Mob Arena classes and waves",
              link: "/games/mob-arena-classes-and-waves/",
            },
            { label: "Search and Destroy", link: "/search-and-destroy/" },
            {
              label: "Search and Destroy reference",
              collapsed: true,
              items: [
                { label: "Kits", link: "/games/search-and-destroy-kits/" },
                { label: "Bombs", link: "/games/search-and-destroy-bombs/" },
                {
                  label: "Match details",
                  link: "/games/search-and-destroy-match/",
                },
              ],
            },
            { label: "Creative", link: "/creative/" },
            { label: "Creative plots", link: "/creative-plots/" },
            {
              label: "Creative plot maintenance",
              link: "/creative-plot-maintenance/",
            },
            { label: "Creative plot copies", link: "/creative-plot-copies/" },
          ],
        },
        {
          label: "Command reference",
          collapsed: true,
          items: [
            { label: "All commands", link: "/commands/all/" },
            { label: "Travel", link: "/commands/travel/" },
            { label: "Camps and towns", link: "/commands/camps-and-towns/" },
            {
              label: "Claims, locks, and PvP",
              link: "/commands/claims-locks-and-pvp/",
            },
            { label: "Graves", link: "/commands/graves/" },
            {
              label: "Crystals and shops",
              link: "/commands/crystals-and-shops/",
            },
            {
              label: "Sorting and banks",
              link: "/commands/sorting-and-banks/",
            },
            { label: "Progression", link: "/commands/progression/" },
            { label: "Quests", link: "/commands/quests/" },
            { label: "Games", link: "/commands/games/" },
            { label: "Creative", link: "/commands/creative/" },
            {
              label: "Chat and settings",
              link: "/commands/chat-and-settings/",
            },
            { label: "Friends", link: "/commands/friends/" },
            { label: "Mail and Discord", link: "/commands/mail-and-discord/" },
            { label: "Help and tickets", link: "/commands/help-and-tickets/" },
          ],
        },
        {
          label: "Community",
          collapsed: true,
          items: [
            { label: "Norms", link: "/norms/" },
            { label: "Common commands", link: "/community/commands/" },
            {
              label: "Help with common problems",
              link: "/community/help-with-common-problems/",
            },
            { label: "Chat and mail", link: "/community/chat-and-mail/" },
            { label: "Voice chat", link: "/community/voice-chat/" },
            { label: "Discord", link: "/discord/" },
          ],
        },
      ],
      social: [
        {
          href: "https://github.com/orgs/the-storm-mc/repositories",
          icon: "github",
          label: "The Storm on GitHub",
        },
        {
          href: discordInvites.surfaces.docs.url,
          icon: "discord",
          label: "The Storm Discord",
        },
      ],
      title: "The Storm",
    }),
  ],
  output: "static",
  site: "https://docs.ts-mc.net",
  trailingSlash: "always",
});
