import { defineArchitecture } from "@shepherdjerred/architecture";
import { everythingExcept } from "./architecture/layers.ts";

/**
 * The marketing site is Astro: `pages/` and `layouts/` are `.astro` templates,
 * with React islands and Astro components under `components/`, shared helpers
 * in `lib/`, and static content in `data/`.
 *
 * `check-architecture` analyses both `.ts`/`.tsx` modules and `.astro`
 * frontmatter / bundled `<script>` blocks, so these boundaries cover the full
 * module graph including the page and layout trees.
 */
export default defineArchitecture({
  boundaries: [
    {
      name: "lib-does-not-depend-on-the-site",
      comment:
        "`lib/` holds colours, marketing copy constants, and the OG-image template — things " +
        "a page or an island reaches for. Importing a component or a layout " +
        "back out of it inverts that and makes the helper unusable from an `.astro` file that " +
        "does not already render the component.",
      from: "lib",
      to: ["components", "data", "layouts", "pages"],
    },
    {
      name: "data-does-not-depend-on-the-site",
      comment:
        "`data/` is static content — the changelog and the showcase list. It is rendered by " +
        "components and pages, so depending on one would tie a piece of copy to a particular " +
        "presentation of it.",
      from: "data",
      to: ["components", "layouts", "lib", "pages"],
    },
    {
      name: "components-do-not-depend-on-the-page-tree",
      comment:
        "Islands are placed by pages and layouts, and read helpers and static content. " +
        "Reaching back into a page or a layout would tie an island to one place it is " +
        "shown.",
      from: "components",
      to: everythingExcept("components", "data", "lib"),
    },
    {
      name: "layouts-do-not-depend-on-pages",
      comment:
        "Layouts wrap pages; importing a route back out of `pages/` inverts that " +
        "direction and couples a shared shell to a specific page.",
      from: "layouts",
      to: ["pages"],
    },
  ],
  owners: [
    {
      name: "pages-are-route-entrypoints",
      comment:
        "Astro routes files under `pages/` by path. No source module imports a page.",
      module: "pages",
    },
    {
      name: "middleware-is-loaded-by-astro",
      comment:
        "Astro loads this file by name. It is not a module for others to use.",
      module: "middleware",
    },
    {
      name: "assert-stub-is-a-bundler-alias",
      comment:
        "An alias that Vite puts in place of a server-only package in the browser bundle. No source file imports it by path.",
      module: "assert-stub",
    },
    {
      name: "resvg-stub-is-a-bundler-alias",
      comment:
        "An alias that Vite puts in place of a server-only package in the browser bundle. No source file imports it by path.",
      module: "resvg-stub",
    },
    {
      name: "satori-stub-is-a-bundler-alias",
      comment:
        "An alias that Vite puts in place of a server-only package in the browser bundle. No source file imports it by path.",
      module: "satori-stub",
    },
  ],
});
