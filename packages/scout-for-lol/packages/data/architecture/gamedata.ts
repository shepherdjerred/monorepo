import type { ArchitectureDefinition } from "@shepherdjerred/architecture/definition";
import { everythingExcept } from "./layers.ts";

/** Riot documents, the committed static data and what is derived from them. */
export const gamedata = {
  boundaries: [
    {
      name: "browser-assets-only-read-data-dragon",
      comment:
        "Web pages import this module for picture URLs, so everything it imports lands in their " +
        "bundle.",
      from: "browser-assets",
      to: everythingExcept("browser-assets", "data-dragon"),
    },
    {
      name: "data-dragon-does-not-know-its-readers",
      comment:
        "`data-dragon/` reads the committed snapshot. A weekly job rewrites that snapshot, so it " +
        "must not depend on reports, tips or facts made from it. Only its tests import " +
        "`browser-assets`.",
      from: "data-dragon",
      to: everythingExcept(
        "data-dragon",
        "browser-assets",
        "model/arena",
        "model/core",
        "model/riot",
      ),
    },
    {
      name: "league-only-describes-riot-documents",
      comment:
        "`league/` validates the raw match, timeline and spectator JSON, which is canonical. The " +
        "report lake and Scout's own match shape are derived from it and can be rebuilt, so it " +
        "must not import them.",
      from: "league",
      to: everythingExcept("league", "model/core", "model/riot", "testing"),
    },
    {
      name: "lane-priors-only-count-raw-matches",
      comment:
        "Lane priors are counted from raw matches. The backend uses them to guess the lanes of a " +
        "live game, so they must not read Scout's own match shape, which may hold such a guess.",
      from: "lane-priors",
      to: everythingExcept("lane-priors", "league", "model/riot"),
    },
    {
      name: "meta-only-names-riot-terms",
      comment:
        "These schemas validate champion statistics in web pages. They must not bring a feature " +
        "or the static data into the page.",
      from: "meta",
      to: everythingExcept("meta", "model/riot"),
    },
    {
      name: "game-facts-do-not-know-their-pages",
      comment:
        "Facts are generated from static data for every tooltip. `tips/` is permitted for the " +
        "glossary that supplies the keyword facts.",
      from: "game-facts",
      to: everythingExcept(
        "game-facts",
        "browser-assets",
        "data-dragon",
        "tips",
      ),
    },
    {
      name: "tips-only-build-on-game-knowledge",
      comment:
        "A tip states what is true of the game for everyone. It must not read one player's " +
        "matches, reports, Dares or progress.",
      from: "tips",
      to: everythingExcept(
        "tips",
        "data-dragon",
        "game-facts",
        "lane-priors",
        "meta",
        "model/core",
        "model/riot",
      ),
    },
  ],
} satisfies ArchitectureDefinition;
