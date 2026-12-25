import type { ArchitectureDefinition } from "@shepherdjerred/architecture/definition";
import { everythingExcept } from "./layers.ts";

/** Schemas of one surface, sample data and the package entry points. */
export const surfaces = {
  boundaries: [
    {
      name: "customs-only-use-shared-vocabulary",
      comment:
        "A tournament custom game has its own provenance. Importing the match, league or client " +
        "schemas would blur it with an ordinary match or a client observation.",
      from: "customs",
      to: everythingExcept("customs", "model/core", "model/riot"),
    },
    {
      name: "scout-client-only-shares-explore",
      comment:
        "The desktop app is held to these contracts across releases. Only the Explore turn is " +
        "shared with the web, so any other import could change a released contract by accident.",
      from: "scout-client",
      to: everythingExcept("scout-client", "model/reports"),
    },
    {
      name: "examples-use-the-public-model",
      comment:
        "Examples are sample matches for pages and demos. They use the model as another package " +
        "would and never a raw Riot document.",
      from: "example",
      to: everythingExcept("example", "model/index"),
    },
  ],
  owners: [
    {
      name: "package-barrel",
      comment:
        "`index.ts` is what other packages import. A module here that imports it loads every " +
        "layer at once and can close a cycle through all of them.",
      module: "index",
    },
    {
      name: "model-barrel",
      comment:
        "`model/index.ts` re-exports every slice, so an import of it reaches them all and hides " +
        "which one is needed. Import the slice's own module.",
      module: "model/index",
      allowedFrom: ["index", "example"],
    },
    {
      name: "test-fixtures",
      comment:
        "`testing/` holds made-up matches and champions, so only tests may import it.",
      module: "testing",
      tests: "exempt",
    },
  ],
} satisfies ArchitectureDefinition;
