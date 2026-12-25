import type { ArchitectureDefinition } from "@shepherdjerred/architecture/definition";
import { everythingExcept } from "./layers.ts";

/** The ways into the package, and the fixtures only tests may use. */
export const entrypoints = {
  boundaries: [
    {
      name: "browser-entry-only-exposes-snapshot-style",
      comment:
        "The web app imports `browser.ts`. It may name what a snapshot looks like; anything that " +
        "renders an image on the server stays out of the app's bundle.",
      from: "browser",
      to: everythingExcept("browser", "html/snapshot"),
    },
  ],
  owners: [
    {
      name: "package-barrel",
      comment:
        "`index.ts` is what other packages import. A module here that imports it loads every " +
        "layout at once and can close a cycle through all of them.",
      module: "index",
    },
    {
      name: "worker-entry-point",
      comment:
        "Importing the worker marks the current thread as the render thread and starts its " +
        "message loop. It is started by URL and never imported.",
      module: "html/render-worker",
    },
    {
      name: "test-fixtures",
      comment: "`testing/` holds made-up matches, so only tests may import it.",
      module: "testing",
      tests: "exempt",
    },
  ],
} satisfies ArchitectureDefinition;
