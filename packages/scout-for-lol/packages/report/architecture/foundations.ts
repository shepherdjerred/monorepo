import type { ArchitectureDefinition } from "@shepherdjerred/architecture/definition";
import { everythingExcept } from "./layers.ts";

/** The shared bottom of every image: static pictures, helpers and the worker that rasterizes. */
export const foundations = {
  boundaries: [
    {
      name: "assets-is-a-leaf",
      comment:
        "`assets/` holds static files every renderer may load. It must not import rendering code, " +
        "or a file could not be loaded without the layouts that use it.",
      from: "assets",
      to: everythingExcept("assets"),
    },
    {
      name: "game-images-do-not-know-who-draws-them",
      comment:
        "`game-images/` caches champion, item, spell and rune pictures as data URIs. The worker " +
        "and every layout wait for it to load, so it must not import either.",
      from: "game-images",
      to: everythingExcept("game-images"),
    },
    {
      name: "html-shared-does-not-depend-on-a-layout",
      comment:
        "`html/shared/` holds the helpers every report layout builds on. Importing a layout back " +
        "would make a shared helper part of one layout's cycle and break the others.",
      from: "html/shared",
      to: everythingExcept("html/shared", "game-images"),
    },
    {
      name: "lane-icon-is-a-leaf",
      comment:
        "The lane icon is one picture inside a champion row. It must not know the row or report " +
        "around it.",
      from: "html/lane",
      to: everythingExcept("html/lane"),
    },
    {
      name: "ranked-badge-is-a-leaf",
      comment:
        "The badge draws a rank it is given. The site renders it in a browser through the " +
        "standard report, so it must not reach the worker or a rasterizer.",
      from: "html/ranked-badge",
      to: everythingExcept("html/ranked-badge"),
    },
    {
      name: "echarts-image-only-draws-an-option",
      comment:
        "It turns any ECharts option into an SVG or PNG. Which chart it is belongs to " +
        "`html/charts/` and `html/snapshot/`, and the worker loads it without them.",
      from: "html/echarts-image",
      to: everythingExcept("html/echarts-image"),
    },
    {
      name: "worker-protocol-only-declares-messages",
      comment:
        "Both threads load the messages before either renders. An import of a layout or of the " +
        "image cache would delay the worker's first listener and drop early messages.",
      from: "html/render-worker-protocol",
      to: everythingExcept("html/render-worker-protocol", "html/shared"),
    },
    {
      name: "worker-client-does-not-render",
      comment:
        "The client runs on the main thread and only sends work. Importing a layout or rasterizer " +
        "would load it on the thread the worker exists to keep free.",
      from: "html/render-worker-client",
      to: everythingExcept(
        "html/render-worker-client",
        "game-images",
        "html/render-worker-protocol",
      ),
    },
    {
      name: "svg-to-png-does-not-know-the-layout",
      comment:
        "Every layout ends in this step, so it must depend on none of them. It lives apart from " +
        "`html/index.tsx` for that reason.",
      from: "html/svg-to-png",
      to: everythingExcept(
        "html/svg-to-png",
        "html/render-worker-client",
        "html/render-worker-protocol",
      ),
    },
  ],
} satisfies ArchitectureDefinition;
