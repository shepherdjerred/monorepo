import type { ArchitectureDefinition } from "@shepherdjerred/architecture/definition";
import { everythingExcept } from "./layers.ts";

/** Leaves, and the core and Riot vocabulary everything else is written in. */
export const foundations = {
  boundaries: [
    {
      name: "util-is-a-leaf",
      comment:
        "`util.ts` formats a string. Anything it imports becomes a dependency of the Riot " +
        "vocabulary.",
      from: "util",
      to: everythingExcept("util"),
    },
    {
      name: "seasons-is-a-leaf",
      comment:
        "The season calendar is read by Riot and competition schemas alike, so it must not depend " +
        "on either. A season says when its rank reset falls, in the terms of `rank-resets/`.",
      from: "seasons",
      to: everythingExcept("seasons", "rank-resets"),
    },
    {
      name: "rank-resets-only-know-seasons",
      comment:
        "The Riot vocabulary asks the season calendar whether a rank was reset, so the resets " +
        "must not depend on that vocabulary either.",
      from: "rank-resets",
      to: everythingExcept("rank-resets", "seasons"),
    },
    {
      name: "build-identity-is-a-leaf",
      comment:
        "The web app and the backend each compare their release with it at startup. It must not " +
        "load schemas or static game data to do that.",
      from: "build-identity",
      to: everythingExcept("build-identity"),
    },
    {
      name: "polling-config-is-a-leaf",
      comment:
        "Polling limits and intervals are plain numbers, so any caller can read one without " +
        "loading a schema.",
      from: "polling-config",
      to: everythingExcept("polling-config"),
    },
    {
      name: "permissions-are-self-contained",
      comment:
        "The permission catalog generates a committed JSON file and decides access. It must not " +
        "depend on the features it guards.",
      from: "model/permissions",
      to: everythingExcept("model/permissions"),
    },
    {
      name: "core-only-knows-riot-regions",
      comment:
        "`model/core/` holds identifiers, routes and form inputs that every slice uses, so it " +
        "must not import a slice. `model/riot/` is permitted for the region that `routes.ts` maps " +
        "to a platform.",
      from: "model/core",
      to: everythingExcept("model/core", "model/riot"),
    },
    {
      name: "riot-does-not-know-scout-features",
      comment:
        "`model/riot/` names what Riot defines: champions, ranks, queues, accounts. It must not " +
        "import a Scout feature built on them. `data-dragon/` is permitted because the champion " +
        "registry reads its champion list.",
      from: "model/riot",
      to: everythingExcept(
        "model/riot",
        "data-dragon",
        "model/core",
        "seasons",
        "testing",
        "util",
      ),
    },
  ],
} satisfies ArchitectureDefinition;
