import type { ArchitectureDefinition } from "@shepherdjerred/architecture/definition";
import { everythingExcept } from "./layers.ts";

/** Scout's own schemas, one slice per feature. */
export const model = {
  boundaries: [
    {
      name: "scoutql-depends-only-on-core-and-reports",
      comment:
        "`model/scoutql/` is the ScoutQL v2 language. It compiles against the core and report " +
        "schemas and nothing else; reaching into another model slice or catalogue would make the " +
        "language impossible to test or reuse on its own.",
      from: "model/scoutql",
      to: everythingExcept("model/scoutql", "model/core", "model/reports"),
    },
    {
      name: "arena-only-extends-riot-shapes",
      comment:
        "Arena describes teams, placements and augments of one match. The static catalog and " +
        "Scout's match shape import it, so it must not import them.",
      from: "model/arena",
      to: everythingExcept("model/arena", "league", "model/riot"),
    },
    {
      name: "matches-do-not-know-their-readers",
      comment:
        "A match is parsed once and then read by reports, Dares and competitions. An import of a " +
        "reader would tie every match to that feature.",
      from: "model/matches",
      to: everythingExcept(
        "model/matches",
        "data-dragon",
        "league",
        "model/arena",
        "model/core",
        "model/riot",
        "testing",
      ),
    },
    {
      name: "competitions-do-not-depend-on-reports",
      comment:
        "Reports reuse the competition schedule and identifiers. The reverse import would join " +
        "the two features into one.",
      from: "model/competitions",
      to: everythingExcept(
        "model/competitions",
        "model/core",
        "model/riot",
        "seasons",
      ),
    },
    {
      name: "dares-only-use-shared-vocabulary",
      comment:
        "A Dare is a query, a target and a deadline. Explore links to a Dare but does not own it, " +
        "so a Dare must not import reports or Explore.",
      from: "model/dares",
      to: everythingExcept("model/dares", "model/core", "model/riot"),
    },
    {
      name: "operations-only-name-pipeline-work",
      comment:
        "An operator action names a match, notification or batch by identifier and must not " +
        "import the feature that made it. Only its test imports `confirmation-intent`; the intent " +
        "union imports the operation arms, not the reverse.",
      from: "model/operations",
      to: everythingExcept("model/operations", "model/confirmation-intent"),
    },
    {
      name: "progression-only-reads-lake-columns",
      comment:
        "Challenges, duels and the hall score rows of the report lake, whose columns " +
        "`model/reports/` declares. They must not depend on Dares or competitions, which have " +
        "rules of their own.",
      from: "model/progression",
      to: everythingExcept(
        "model/progression",
        "model/core",
        "model/reports",
        "model/riot",
      ),
    },
    {
      name: "reports-do-not-know-the-query-language",
      comment:
        "ScoutQL compiles against the report and lake schemas, so they must not import it back, " +
        "nor a feature that reads the lake. `scout-client/` is permitted for the coach context " +
        "that the scenario corpus stages.",
      from: "model/reports",
      to: everythingExcept(
        "model/reports",
        "browser-assets",
        "data-dragon",
        "league",
        "model/competitions",
        "model/core",
        "model/riot",
        "scout-client",
      ),
    },
    {
      name: "confirmation-intents-only-wrap-form-schemas",
      comment:
        "An intent stores the same input the web form posts, so it imports those schemas and " +
        "nothing that computes a result.",
      from: "model/confirmation-intent",
      to: everythingExcept(
        "model/confirmation-intent",
        "model/competitions",
        "model/core",
        "model/operations",
        "model/reports",
        "model/riot",
      ),
    },
  ],
} satisfies ArchitectureDefinition;
