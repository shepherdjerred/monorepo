import { readFile } from "node:fs/promises";
import { env } from "node:process";
import { fileURLToPath } from "node:url";
import sitemap from "@astrojs/sitemap";
import starlight from "@astrojs/starlight";
import { defineConfig } from "astro/config";
import { z } from "astro/zod";
import astroOpenGraphImages from "astro-opengraph-images";
import { ogTemplate } from "./src/lib/og-template.ts";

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

const luckiestGuyFont = await readFile(
  fileURLToPath(
    new URL(
      "../glitter-boys-launcher/assets/LuckiestGuy-Regular.ttf",
      import.meta.url,
    ),
  ),
);
const atkinsonFont = await readFile(
  fileURLToPath(
    new URL(
      "../glitter-boys-launcher/assets/AtkinsonHyperlegible-Regular.ttf",
      import.meta.url,
    ),
  ),
);

const turboHash = env["TURBO_HASH"] ?? "";

export default defineConfig({
  vite: {
    define:
      turboHash === ""
        ? {}
        : {
            "import.meta.env.PUBLIC_BUGSINK_RELEASE": JSON.stringify(
              `glitter-boys@turbo:${turboHash}`,
            ),
          },
  },
  // Starlight 0.43 stopped forcing `:where()` scoping; keep the specificity
  // these overrides and custom styles were written against.
  scopedStyleStrategy: "where",
  site: "https://glitter-boys.com",
  output: "static",
  trailingSlash: "always",
  build: { format: "directory" },
  integrations: [
    sitemap(),
    starlight({
      title: "Glitter Boys",
      favicon: "/favicon.svg",
      head: [
        {
          tag: "script",
          attrs: {
            defer: true,
            src: "https://t.sjer.red/t.js",
            "data-site": "glitter-boys",
            "data-token": analyticsRegistry.projectToken,
            "data-ingest": "https://t.sjer.red",
            "data-allowed-hosts": "glitter-boys.com",
          },
        },
        {
          tag: "meta",
          attrs: { name: "theme-color", content: "#241046" },
        },
        {
          tag: "link",
          attrs: {
            rel: "alternate icon",
            href: "/favicon.ico",
            sizes: "16x16 32x32",
          },
        },
        {
          tag: "link",
          attrs: { rel: "manifest", href: "/site.webmanifest" },
        },
        {
          tag: "link",
          attrs: {
            rel: "apple-touch-icon",
            sizes: "180x180",
            href: "/apple-touch-icon.png",
          },
        },
      ],
      description: "Game setup guides for the Glitter Boys.",
      customCss: ["./src/styles/docs.css"],
      components: {
        Head: "./src/components/Head.astro",
        SiteTitle: "./src/components/DocsTitle.astro",
      },
      pagefind: true,
      sidebar: [
        { label: "Start here", link: "/docs/" },
        { label: "Windows launcher", link: "/docs/launcher/" },
        {
          label: "Mac + Windows crossplay",
          items: [
            { label: "Overview & compatibility", link: "/docs/crossplay/" },
            { label: "Windows setup", link: "/docs/crossplay/windows/" },
            {
              label: "BO3 Steam + T7Patch",
              link: "/docs/crossplay/windows/bo3/",
            },
            {
              label: "macOS setup (Apple silicon)",
              link: "/docs/crossplay/macos/",
            },
            { label: "Play together", link: "/docs/crossplay/play-together/" },
          ],
        },
        {
          label: "Advanced: manual Windows setup",
          items: [
            { label: "Modern Warfare 2", link: "/docs/iw4/" },
            { label: "World at War", link: "/docs/t4/" },
            { label: "Black Ops", link: "/docs/t5/" },
            { label: "Black Ops II", link: "/docs/t6/" },
            { label: "Black Ops III", link: "/docs/t7/" },
          ],
        },
      ],
    }),
    astroOpenGraphImages({
      options: {
        fonts: [
          {
            name: "Luckiest Guy",
            weight: 400,
            style: "normal",
            data: luckiestGuyFont,
          },
          {
            name: "Atkinson Hyperlegible",
            weight: 400,
            style: "normal",
            data: atkinsonFont,
          },
        ],
      },
      render: ogTemplate,
      pathFilter: ({ pathname }) => {
        const normalized = pathname.replaceAll(/^\/+|\/+$/gu, "");
        return normalized !== "404" && normalized !== "404.html";
      },
    }),
  ],
});
