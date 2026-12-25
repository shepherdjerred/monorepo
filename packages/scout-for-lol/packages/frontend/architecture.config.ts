import { defineArchitecture } from "@shepherdjerred/architecture";
import { everythingExcept } from "./architecture/layers.ts";

/**
 * The marketing site is Astro: `pages/` and `layouts/` are almost entirely
 * `.astro`, with React islands under `components/`, shared helpers in `lib/`
 * and static content in `data/`.
 *
 * That shapes what can be enforced here, and it is worth being explicit about
 * it. dependency-cruiser reads the `.ts`/`.tsx` half of this package — 83
 * modules — and not the 38 `.astro` files, so these rules constrain the
 * islands and the helpers beneath them rather than the page tree. They are
 * still worth having: `lib/` and `data/` are what an island reaches for, and
 * they are the parts most likely to accrete a UI import.
 *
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
  ],
  owners: [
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
