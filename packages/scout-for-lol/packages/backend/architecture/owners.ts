import type { ArchitectureDefinition } from "@shepherdjerred/architecture/definition";

/** Modules that only the named files or layers may import. */
export const owners = {
  owners: [
    {
      name: "process-entry-point",
      comment:
        "Importing `index.ts` starts the backend. Only the Discord smoke entry point, which " +
        "starts it on purpose, may do that.",
      module: "index",
      allowedFrom: ["dev-discord"],
    },
    {
      name: "smoke-entry-point",
      comment:
        "Importing `dev-discord.ts` starts the backend against the development guild, so it is " +
        "run and never imported.",
      module: "dev-discord",
    },
    {
      name: "smoke-scenarios",
      comment:
        "Smoke scenarios describe the development guild run. Product code must not branch on " +
        "one, so only the smoke entry point may import them.",
      module: "discord-smoke-scenarios",
      allowedFrom: ["dev-discord"],
    },
    {
      name: "composition-root",
      comment:
        "`runtime/` starts the subsystems of a role. A module that imports it could ask which " +
        "role it runs under and grow behaviour the capability table does not describe.",
      module: "runtime",
      allowedFrom: ["index"],
    },
    {
      name: "test-harness",
      comment:
        "`testing/` holds fixtures, doubles and a database harness, so product code must not " +
        "import it. The files allowed here are fixtures kept beside what they set up and the " +
        "local design-audit seed.",
      module: "testing",
      allowedFrom: [
        "customs/test-database",
        ...[
          "arena-fixture",
          "champion-builds",
          "champion-fixture",
          "compare-fixture",
          "friends-fixture",
          "home-fixture",
          "match-fixture",
          "player-page-fixture",
          "seed",
          "server-fixture",
          "story-fixture",
          "tooltip-fixture",
        ].map((name) => `database/design-audit-${name}`),
        "database/durable/pipeline-gaps.test-fixtures.ts",
        "database/migration-replay.test-fixtures.ts",
        "durable/match/intent-retirement.test-fixtures.ts",
        "live-roster/live-roster.test-fixtures.ts",
        "trpc/router/consumer/compare/compare-test-lobbies",
      ],
      tests: "exempt",
    },
    {
      name: "voice-connections",
      comment:
        "One manager holds the single voice connection each guild may have. Another importer " +
        "could join or leave a channel under a session that is using it.",
      module: "voice",
      allowedFrom: ["discord", "voice-assistant"],
    },
    {
      name: "match-cards",
      comment:
        "`explore-match/` builds the match and loadout cards Explore and the web show. A " +
        "feature that needs match rows reads them from `reports/`, not from a card.",
      module: "explore-match",
      allowedFrom: ["explore", "trpc"],
    },
  ],
} satisfies ArchitectureDefinition;
