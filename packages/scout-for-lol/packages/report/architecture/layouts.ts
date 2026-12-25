import type { ArchitectureDefinition } from "@shepherdjerred/architecture/definition";
import { everythingExcept } from "./layers.ts";

/** The images themselves. No layout imports another one. */
export const layouts = {
  boundaries: [
    {
      name: "champion-row-does-not-know-its-report",
      comment:
        "A champion row draws one player. The report and team that hold it pass in what it needs.",
      from: "html/champion",
      to: everythingExcept(
        "html/champion",
        "game-images",
        "html/lane",
        "html/shared",
      ),
    },
    {
      name: "team-only-stacks-champion-rows",
      comment:
        "A team is a header above champion rows. Anything else it needs comes from the report " +
        "that holds it.",
      from: "html/team",
      to: everythingExcept("html/team", "html/champion"),
    },
    {
      name: "standard-report-stays-browser-safe",
      comment:
        "The marketing site renders this component in a browser. The worker, rasterizer and other " +
        "layouts would bring server code into its bundle.",
      from: "html/report",
      to: everythingExcept("html/report", "html/ranked-badge", "html/team"),
    },
    {
      name: "ranked-banner-is-one-layout",
      comment:
        "The banner shares only helpers with the other layouts, so changing one cannot move " +
        "another. Only its test imports `html/index`; a module that did would close a cycle, " +
        "which the cycle rule refuses.",
      from: "html/ranked-banner",
      to: everythingExcept(
        "html/ranked-banner",
        "game-images",
        "html/index",
        "html/shared",
        "html/svg-to-png",
      ),
    },
    {
      name: "ranked-square-is-one-layout",
      comment:
        "The square shares only helpers with the other layouts, so changing one cannot move " +
        "another. Only its test imports `html/index`; a module that did would close a cycle, " +
        "which the cycle rule refuses.",
      from: "html/ranked-square",
      to: everythingExcept(
        "html/ranked-square",
        "game-images",
        "html/index",
        "html/shared",
        "html/svg-to-png",
      ),
    },
    {
      name: "match-dispatch-only-knows-rift-reports",
      comment:
        "`html/index.tsx` picks among the standard, banner and square reports of one completed " +
        "match. Arena, Classic, loading screens and charts are called directly and must not be " +
        "added to this choice. Only its test imports `html/svg-to-png`.",
      from: "html/index",
      to: everythingExcept(
        "html/index",
        "game-images",
        "html/ranked-banner",
        "html/ranked-square",
        "html/render-worker-client",
        "html/render-worker-protocol",
        "html/report",
        "html/shared",
        "html/svg-to-png",
      ),
    },
    {
      name: "arena-is-one-layout",
      comment:
        "Arena has its own match shape and canvas. It may use the picture cache and the worker, " +
        "never another layout or the match dispatcher.",
      from: "html/arena",
      to: everythingExcept(
        "html/arena",
        "game-images",
        "html/render-worker-client",
        "html/render-worker-protocol",
        "html/svg-to-png",
      ),
    },
    {
      name: "classic-is-one-layout",
      comment:
        "Classic has its own match shape, fonts and canvas. It may use the shared helpers and the " +
        "worker, never another layout or the match dispatcher. Its owner rule keeps `testing/` to " +
        "tests.",
      from: "html/classic",
      to: everythingExcept(
        "html/classic",
        "game-images",
        "html/render-worker-client",
        "html/render-worker-protocol",
        "html/shared",
        "html/svg-to-png",
        "testing",
      ),
    },
    {
      name: "loading-screen-is-one-layout",
      comment:
        "A loading screen is drawn before a match has a result, so it must not import a layout " +
        "that reads one, nor `html/shared/`, whose helpers grade a finished match.",
      from: "html/loading-screen",
      to: everythingExcept(
        "html/loading-screen",
        "game-images",
        "html/render-worker-client",
        "html/render-worker-protocol",
        "html/svg-to-png",
      ),
    },
    {
      name: "charts-do-not-depend-on-a-report",
      comment:
        "Charts plot the series they are given. They must not import a match layout, or the " +
        "snapshots that reuse their theme.",
      from: "html/charts",
      to: everythingExcept(
        "html/charts",
        "html/echarts-image",
        "html/render-worker-client",
        "html/render-worker-protocol",
      ),
    },
    {
      name: "snapshot-only-builds-on-charts",
      comment:
        "A snapshot draws a stored query result, and the web app draws the same option in a " +
        "browser. It must not import a match layout or the picture cache.",
      from: "html/snapshot",
      to: everythingExcept(
        "html/snapshot",
        "html/charts",
        "html/echarts-image",
      ),
    },
    {
      name: "discord-screenshot-only-frames-an-image",
      comment:
        "It frames a finished PNG in a mock Discord chat. The caller chooses the image, so it " +
        "must not import a layout.",
      from: "html/discord-screenshot",
      to: everythingExcept("html/discord-screenshot", "html/svg-to-png"),
    },
  ],
} satisfies ArchitectureDefinition;
