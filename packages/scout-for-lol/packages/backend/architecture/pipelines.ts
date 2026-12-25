import type { ArchitectureDefinition } from "@shepherdjerred/architecture/definition";
import { everythingExcept } from "./layers.ts";

/**
 * The layers that move match data, and the two small ones beside them. `league`,
 * `scout-client` and `temporal` hold modules with a stricter rule in
 * `evidence.ts`; that rule adds to the one here.
 */
export const pipelines = {
  boundaries: [
    {
      name: "league-does-not-import-an-entry-point",
      comment:
        "Match processing schedules work and posts results, so it uses most features. It must " +
        "not reach the voice assistant, match cards, custom game control, the HTTP server or " +
        "operator actions.",
      from: "league",
      to: everythingExcept(
        "league",
        "analytics",
        "config",
        "configuration",
        "dares",
        "database",
        "discord",
        "evidence",
        "explore",
        "lib",
        "metrics",
        "progression",
        "report-lake",
        "report-store",
        "reports",
        "scout-client",
        "storage",
        "temporal",
        "trpc",
        "utils",
      ),
    },
    {
      name: "scout-client-does-not-import-a-server-or-reports",
      comment:
        "This layer receives what the desktop client uploads and answers its questions. The " +
        "HTTP server mounts it, and rendering, storing and scheduling a report happen elsewhere.",
      from: "scout-client",
      to: everythingExcept(
        "scout-client",
        "analytics",
        "coach",
        "config",
        "configuration",
        "customs",
        "database",
        "discord",
        "durable",
        "evidence",
        "explore",
        "league",
        "lib",
        "metrics",
        "progression",
        "report-lake",
        "storage",
        "temporal",
        "trpc",
        "utils",
        "voice-assistant",
      ),
    },
    {
      name: "temporal-does-not-import-another-entry-point",
      comment:
        "Workflows and Activities run in a worker. tRPC, the HTTP server and the voice " +
        "assistant are ways in for other runtime roles, so an import of one would load it into " +
        "the worker.",
      from: "temporal",
      to: everythingExcept(
        "temporal",
        "analytics",
        "coach",
        "config",
        "configuration",
        "customs",
        "dares",
        "database",
        "discord",
        "durable",
        "evidence",
        "explore",
        "league",
        "lib",
        "live-roster",
        "metrics",
        "observability",
        "operations",
        "progression",
        "report-lake",
        "report-store",
        "reports",
        "scout-client",
        "storage",
        "support",
        "tips",
        "utils",
      ),
    },
    {
      name: "match-cards-draw-lake-rows",
      comment:
        "A card is drawn from the lake and the queries over it. It must not know Explore or " +
        "tRPC, which show it, or the database, where guilds and accounts live.",
      from: "explore-match",
      to: everythingExcept(
        "explore-match",
        "report-lake",
        "reports",
        "scout-client",
      ),
    },
    {
      name: "voice-only-holds-connections",
      comment:
        "`voice/` joins, leaves and plays audio in a channel. What is said, and to whom, is " +
        "decided by the callers, so it needs no feature, setting or store.",
      from: "voice",
      to: everythingExcept("voice", "utils"),
    },
  ],
} satisfies ArchitectureDefinition;
