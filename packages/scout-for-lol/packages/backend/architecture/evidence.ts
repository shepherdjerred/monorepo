import type { ArchitectureDefinition } from "@shepherdjerred/architecture/definition";
import { everythingExcept } from "./layers.ts";

/**
 * Modules that fetch match evidence or choose between its sources. Processing
 * takes what `evidence/` resolved instead of reaching for one of them.
 */
const sourceAcquisition = [
  "scout-client",
  "league/api",
  "league/tasks/postmatch/match-data-fetcher",
  "league/tasks/prematch/client-bot-roster",
];

/**
 * `everythingExcept` for a layer that may import League logic but no source
 * acquisition. `league` holds three of those modules, so it cannot be a target
 * beside them.
 */
function everythingExceptResolvedLeague(...allowed: string[]): string[] {
  return [
    ...everythingExcept("league", "scout-client", ...allowed),
    ...sourceAcquisition,
  ];
}

/** Who may fetch match evidence, and who takes it as already resolved. */
export const evidence = {
  boundaries: [
    ...[
      "temporal/match/match-context",
      "league/tasks/postmatch/match-report-standard",
      "temporal/prematch/prematch-context",
      "temporal/prematch/prematch-reads",
    ].map((from) => ({
      name: `resolved-evidence-${from.replaceAll("/", "-")}`,
      comment:
        "Processing consumes resolved evidence; source acquisition and selection stay behind the evidence boundary.",
      from,
      to: [...sourceAcquisition],
    })),
    {
      name: "evidence-does-not-apply-effects",
      comment:
        "Evidence resolves inputs; effect and transport consumers may depend on it, never the reverse.",
      from: "evidence",
      to: [
        "dares",
        "progression",
        "customs",
        "discord",
        "trpc",
        "temporal",
        "runtime",
      ],
    },
    {
      name: "client-normalizers-are-pure",
      comment:
        "Client adapters validate evidence without database, transport, workflow or effect dependencies.",
      from: "scout-client/canonical",
      to: everythingExcept("scout-client", "durable"),
    },
    {
      name: "riot-api-does-not-depend-on-its-callers",
      comment:
        "The Riot client is an adapter: it spends the rate budget and returns validated " +
        "payloads. A feature, workflow or transport calls it and must not be reachable from it.",
      from: "league/api",
      to: everythingExcept(
        "league",
        "config",
        "configuration",
        "database",
        "evidence",
        "metrics",
        "storage",
        "utils",
      ),
    },
    {
      name: "match-data-fetcher-only-fetches-and-archives",
      comment:
        "The fetcher gets a match from Riot and archives it. Choosing between sources belongs " +
        "to `evidence/`, and acting on the match belongs to its callers.",
      from: "league/tasks/postmatch/match-data-fetcher",
      to: everythingExcept("league", "metrics", "storage"),
    },
    {
      name: "client-bot-roster-only-reads-client-lobbies",
      comment:
        "This source turns stored desktop-client lobbies into a roster. `evidence/` decides " +
        "whether to use it, so it must not know evidence, a workflow or a transport.",
      from: "league/tasks/prematch/client-bot-roster",
      to: everythingExcept("league", "database", "scout-client"),
    },
    {
      name: "progression-reads-resolved-evidence",
      comment:
        "Ladders, duels, halls and challenges score resolved evidence, so source acquisition " +
        "stays behind the evidence boundary. They start workflows and store results; Discord, " +
        "HTTP and Explore present those results and depend on this layer, not the reverse.",
      from: "progression",
      to: everythingExceptResolvedLeague(
        "progression",
        "configuration",
        "database",
        "durable",
        "evidence",
        "lib",
        "metrics",
        "report-lake",
        "reports",
        "temporal",
        "trpc",
      ),
    },
    {
      name: "dares-read-resolved-evidence",
      comment:
        "Dares settle on resolved evidence, so source acquisition stays behind the evidence " +
        "boundary. Explore and tRPC author Dares through this layer; it must not know either. " +
        "`temporal/` is permitted for a test that posts a result through the notification " +
        "workflow.",
      from: "dares",
      to: everythingExceptResolvedLeague(
        "dares",
        "configuration",
        "database",
        "discord",
        "durable",
        "lib",
        "metrics",
        "report-lake",
        "reports",
        "temporal",
      ),
    },
  ],
} satisfies ArchitectureDefinition;
