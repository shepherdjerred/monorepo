import type { ArchitectureDefinition } from "@shepherdjerred/architecture/definition";
import { everythingExcept } from "./layers.ts";

/** Which entry points and other features each feature may not import. */
export const features = {
  boundaries: [
    {
      name: "coach-does-not-know-how-a-review-is-delivered",
      comment:
        "Coach builds a review from evidence and the lake. The desktop client and Explore show " +
        "it, and workflows run it. No Discord, tRPC or HTTP import belongs in that work.",
      from: "coach",
      to: everythingExcept(
        "coach",
        "configuration",
        "database",
        "evidence",
        "explore",
        "report-lake",
        "temporal",
        "voice-assistant",
      ),
    },
    {
      name: "consumer-only-decides-access",
      comment:
        "`consumer/` decides what a signed-in person may see, from guild membership and rollout " +
        "flags. Its callers fetch the data once it has answered, so it needs no data layer.",
      from: "consumer",
      to: everythingExcept(
        "consumer",
        "configuration",
        "explore",
        "lib",
        "trpc",
      ),
    },
    {
      name: "customs-depend-on-the-database-only",
      comment:
        "Managed custom games keep their own provenance. Workflows and client uploads hand a " +
        "result to this layer, so it must not fetch Riot matches or read uploads itself.",
      from: "customs",
      to: everythingExcept("customs", "configuration", "database"),
    },
    {
      name: "discord-does-not-reach-into-pipelines",
      comment:
        "Commands and embeds are a transport over application services. Workflows and match " +
        "processing call Discord to post, so an import the other way would close a loop between " +
        "a command and the job that answers it.",
      from: "discord",
      to: everythingExcept(
        "discord",
        "analytics",
        "config",
        "configuration",
        "dares",
        "database",
        "explore",
        "league",
        "lib",
        "metrics",
        "support",
        "trpc",
        "utils",
        "voice",
        "voice-assistant",
      ),
    },
    {
      name: "explore-does-not-perform-effects",
      comment:
        "Explore answers questions and prepares creations that a person confirms. It must not " +
        "reach operator actions, custom game control, durable match effects or evidence " +
        "admission, and the voice assistant is a front end over it.",
      from: "explore",
      to: everythingExcept(
        "explore",
        "analytics",
        "coach",
        "config",
        "configuration",
        "consumer",
        "dares",
        "database",
        "discord",
        "explore-match",
        "http",
        "league",
        "lib",
        "meta",
        "metrics",
        "progression",
        "report-lake",
        "reports",
        "scout-client",
        "storage",
        "support",
        "temporal",
        "trpc",
        "utils",
      ),
    },
    {
      name: "live-roster-does-not-depend-on-its-readers",
      comment:
        "The live roster records who is in a game. Pages and notifications read what it " +
        "stored, so a transport or report import would point the wrong way.",
      from: "live-roster",
      to: everythingExcept(
        "live-roster",
        "config",
        "configuration",
        "database",
        "league",
        "temporal",
      ),
    },
    {
      name: "meta-depends-on-the-lake-only",
      comment:
        "Champion meta is a rollup of the crawled lake and is served publicly, so it must not " +
        "read the database, where guilds and accounts live. `league/` is permitted for the " +
        "crawl records its tests seed.",
      from: "meta",
      to: everythingExcept("meta", "league", "report-lake", "reports"),
    },
    {
      name: "operations-does-not-depend-on-a-transport-or-feature",
      comment:
        "Operator actions dispatch workflows and read durable state. The machine API, tRPC and " +
        "support call them; going round a workflow into a feature would skip its record.",
      from: "operations",
      to: everythingExcept(
        "operations",
        "configuration",
        "database",
        "lib",
        "report-lake",
        "temporal",
      ),
    },
    {
      name: "reports-do-not-depend-on-the-features-that-query-them",
      comment:
        "Dares, progression, meta, match cards and player pages are built on the query engine " +
        "here, so an import of one of them would make every other one depend on it. `explore/` " +
        "is permitted for a test that compares the two crawl scopes.",
      from: "reports",
      to: everythingExcept(
        "reports",
        "config",
        "configuration",
        "database",
        "discord",
        "evidence",
        "explore",
        "http",
        "league",
        "lib",
        "metrics",
        "report-lake",
        "storage",
        "temporal",
        "trpc",
        "utils",
      ),
    },
    {
      name: "showcase-reads-storage-only",
      comment:
        "The marketing showcase is chosen by a script from archived objects. It must run " +
        "without the application, its database or a Discord client.",
      from: "showcase",
      to: everythingExcept("showcase", "storage"),
    },
    {
      name: "support-does-not-depend-on-the-domain",
      comment:
        "Support carries conversations between a person and an operator. It must keep working " +
        "when a match, report or Explore feature does not, so it imports none of them. `trpc/` " +
        "is permitted for a test that signs in.",
      from: "support",
      to: everythingExcept(
        "support",
        "configuration",
        "database",
        "discord",
        "http",
        "lib",
        "operations",
        "storage",
        "temporal",
        "trpc",
      ),
    },
    {
      name: "tips-choose-from-stored-activity",
      comment:
        "Tips pick a message from recorded usage. The notification workflow sends it, so this " +
        "layer needs no Discord client and no feature it writes about.",
      from: "tips",
      to: everythingExcept(
        "tips",
        "analytics",
        "config",
        "configuration",
        "database",
      ),
    },
    {
      name: "trpc-does-not-import-another-entry-point",
      comment:
        "tRPC, the Discord gateway, the HTTP server and the voice assistant are separate ways " +
        "in, and a runtime role may start one without another. A procedure that needs what one " +
        "of them does calls the service beneath it. `durable/` is permitted for a test.",
      from: "trpc",
      to: everythingExcept(
        "trpc",
        "analytics",
        "consumer",
        "configuration",
        "customs",
        "dares",
        "database",
        "durable",
        "explore",
        "explore-match",
        "league",
        "lib",
        "live-roster",
        "meta",
        "metrics",
        "operations",
        "progression",
        "report-lake",
        "reports",
        "scout-client",
        "storage",
        "support",
        "temporal",
        "utils",
      ),
    },
    {
      name: "voice-assistant-asks-explore",
      comment:
        "Hey Scout is a spoken front end over Explore. It answers through Explore's runs, not " +
        "by querying matches, reports or the lake itself.",
      from: "voice-assistant",
      to: everythingExcept(
        "voice-assistant",
        "analytics",
        "configuration",
        "database",
        "discord",
        "explore",
        "lib",
        "metrics",
        "voice",
      ),
    },
    {
      name: "http-is-limited-to-its-endpoint-adapters",
      comment:
        "`http/` mounts the tRPC handler plus the health, Explore stream, report AI, " +
        "customs, Scout client, operations machine API, public champion meta and Temporal health endpoints. Those adapters are its complete direct application surface; " +
        "a new feature or repository must join tRPC or be introduced explicitly as an HTTP endpoint.",
      from: "http",
      to: everythingExcept(
        "http",
        "trpc",
        "configuration",
        "metrics",
        "database",
        "explore",
        "reports",
        "dares",
        "customs",
        "scout-client",
        "support",
        "temporal",
        "operations",
        "meta",
      ),
    },
  ],
} satisfies ArchitectureDefinition;
