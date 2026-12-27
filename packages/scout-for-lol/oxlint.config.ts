import {
  defaultIgnorePatterns,
  recommended,
} from "@shepherdjerred/oxlint-config";
import { scoutDataLintOverrides } from "./oxlint-data-overrides.ts";

/**
 * Node built-ins the repo bans outright. Shared so the per-package overrides
 * below can re-state them: `no-restricted-imports` options are replaced
 * wholesale by a later override, never merged, so a second block that listed
 * only its own patterns would silently unban `node:fs` for those files.
 */
const restrictedNodeBuiltins = [
  {
    name: "fs",
    message: "Use Bun.file() / Bun.write() instead of Node fs.",
  },
  {
    name: "node:fs",
    message: "Use Bun.file() / Bun.write() instead of Node fs.",
  },
  {
    name: "fs/promises",
    message: "Use Bun.file() / Bun.write() instead of Node fs/promises.",
  },
  {
    name: "child_process",
    message: "Use Bun.spawn() / Bun.$ instead of Node child_process.",
  },
  {
    name: "crypto",
    message: "Use Bun.CryptoHasher or Web Crypto API instead of Node crypto.",
  },
  {
    name: "path",
    message: "Use Bun.pathToFileURL or import from 'node:path' if needed.",
  },
  {
    name: "twisted",
    message:
      "twisted has been removed. Use RiotClient from #src/league/api/client/riot-client.ts or schemas from @scout-for-lol/data.",
  },
];

const restrictedTwistedPattern = {
  group: ["twisted*"],
  message:
    "twisted has been removed. Use RiotClient from #src/league/api/client/riot-client.ts or schemas from @scout-for-lol/data.",
};

const restrictedBackendFromBelowPattern = {
  group: ["@scout-for-lol/backend", "@scout-for-lol/backend/**"],
  message:
    "This package sits below the backend and must not import it. Move the shared piece into @scout-for-lol/domain or @scout-for-lol/data.",
};

// Scout's ids are branded. A raw `string` on one of these property names is
// an id that skipped its parse; a value that is genuinely raw (an operator's
// input, an external payload) says so with `z.input<typeof XSchema>` or the
// external type it came from. Provenance is `MatchDataSource`, not a
// hand-written union.
const scoutRestrictedSyntax = [
  {
    selector:
      "TSPropertySignature[key.name=/^(serverId|guildId|channelId|matchId|puuid|messageId)$/] TSStringKeyword",
    message:
      "Use the id's brand (DiscordGuildId, DiscordChannelId, RiotMatchId, LeaguePuuid, DiscordMessageId); type a raw input as z.input<typeof XSchema>.",
  },
  {
    selector: 'TSUnionType > TSLiteralType[literal.value="SCOUT_CLIENT"]',
    message:
      "Use MatchDataSource from @scout-for-lol/domain/match-processing/states.ts.",
  },
];

export default recommended({
  // The shared config ignores **/build/** (build output); design-system's
  // src/build is hand-written Vite asset middleware and must be linted.
  ignores: [
    ...defaultIgnorePatterns.filter(
      (pattern: string) => pattern !== "**/build/**/*",
    ),
    "**/src-tauri/target/**/*",
    "oxlint.config.ts",
  ],
  react: true,
  accessibility: true,
  customRules: {
    noDtoNaming: true,
    noShadcnThemeTokens: true,
  },
  rules: {
    // Block twisted DTO imports and Node built-ins.
    "no-restricted-imports": [
      "error",
      {
        paths: restrictedNodeBuiltins,
        patterns: [restrictedTwistedPattern],
      },
    ],
  },
  overrides: [
    // The shared libraries sit below the backend. dependency-cruiser cannot see a
    // cross-package edge (its cruise is scoped to one package's tree), so Oxlint
    // owns "Temporal Workflows, report rendering and the data package must not
    // import the backend". The options object replaces the base rule's wholesale,
    // so the shared patterns are restated.
    {
      files: [
        "packages/temporal/**/*.ts",
        "packages/report/**/*.ts",
        "packages/report/**/*.tsx",
        "packages/data/**/*.ts",
      ],
      rules: {
        "no-restricted-imports": [
          "error",
          {
            paths: restrictedNodeBuiltins,
            patterns: [
              restrictedTwistedPattern,
              restrictedBackendFromBelowPattern,
            ],
          },
        ],
      },
    },
    // Branded id and MatchDataSource syntax invariants across all TS/TSX files.
    {
      files: ["**/*.ts", "**/*.tsx"],
      rules: {
        "custom-rules/no-restricted-syntax": [
          "error",
          ...scoutRestrictedSyntax,
        ],
      },
    },
    // `app` consumes the backend's tRPC router *type* only. A value import would
    // pull the server into a browser bundle. Also disable marketing shadcn token
    // rule because `packages/app/` defines live CSS variables in global.css.
    {
      files: ["packages/app/**/*.ts", "packages/app/**/*.tsx"],
      rules: {
        "custom-rules/no-shadcn-theme-tokens": "off",
        "custom-rules/no-restricted-syntax": [
          "error",
          ...scoutRestrictedSyntax,
          {
            selector:
              "ImportDeclaration[importKind!='type'][source.value=/^@scout-for-lol\\/backend(\\/|$)/]",
            message:
              "Only `import type` may cross from the browser apps into the backend. A value import would bundle the server.",
          },
        ],
      },
    },
    // Satori best practices for report components
    {
      files: ["packages/report/**/*.tsx", "packages/report/**/*.ts"],
      rules: { "custom-rules/satori-best-practices": "error" },
    },
    // Structured logging in backend runtime source (excluding tests).
    // CLI scripts under packages/backend/scripts/ intentionally write human and
    // JSON output to stdout (and already carry `no-console: "off"` below).
    {
      files: ["packages/backend/src/**/*.ts"],
      rules: { "custom-rules/prefer-structured-logging": "error" },
    },
    {
      files: [
        "packages/backend/src/**/*.test.ts",
        "packages/backend/src/**/*.integration.test.ts",
      ],
      rules: { "custom-rules/prefer-structured-logging": "off" },
    },
    // Scripts and frontend — console output is expected
    {
      files: [
        "scripts/**/*.ts",
        "**/scripts/**/*.ts",
        "packages/backend/prisma.config.ts",
        "packages/frontend/**/*.ts",
        "packages/frontend/**/*.tsx",
        "packages/report/**/*.ts",
      ],
      rules: {
        "custom-rules/prefer-bun-apis": "off",
        "no-console": "off",
      },
    },
    // Library index files re-export intentionally
    {
      files: [
        "packages/data/src/index.ts",
        "packages/data/src/model/arena/index.ts",
        "packages/data/src/model/index.ts",
        "packages/report/src/browser.ts",
        "packages/report/src/index.ts",
        "packages/temporal/src/index.ts",
        "packages/backend/src/voice/index.ts",
      ],
      rules: { "custom-rules/no-re-exports": "off" },
    },
    // Re-export shims for identity schemas moved to @scout-for-lol/domain.
    // Each file keeps exporting the same schema objects so the existing
    // `@scout-for-lol/data` import sites are untouched and object identity is
    // preserved across both packages.
    {
      files: [
        "packages/data/src/model/competitions/competition.ts",
        "packages/data/src/model/core/discord.ts",
        "packages/data/src/model/riot/league-account.ts",
        "packages/data/src/model/core/routes.ts",
        "packages/data/src/model/matches/match-id.ts",
      ],
      rules: { "custom-rules/no-re-exports": "off" },
    },
    // Test fixtures contain long hash-like strings (PUUIDs, match IDs)
    {
      files: [
        "**/*.test.ts",
        "**/*.test.tsx",
        "**/*.integration.test.ts",
        "**/example/**/*.ts",
      ],
      rules: { "no-secrets/no-secrets": "off" },
    },
    // UI components use shadcn theme tokens by design
    {
      files: [
        "packages/frontend/src/components/ui/**",
        "packages/frontend/src/**/*.test.ts",
        "packages/frontend/src/**/*.test.tsx",
      ],
      rules: { "custom-rules/no-shadcn-theme-tokens": "off" },
    },
    // Browser evaluation callbacks intentionally reference the page's DOM
    // globals and cannot be moved outside page.evaluate().
    {
      files: [
        "packages/design-audit/src/page-checks.ts",
        "packages/design-audit/tests/**/*.ts",
      ],
      rules: {
        "unicorn/consistent-function-scoping": "off",
      },
    },
    {
      files: [
        "packages/design-audit/src/auth.ts",
        "packages/design-audit/src/routes.ts",
      ],
      rules: {
        // Playwright loads these modules in Node, while the package's Bun
        // scripts use Bun.env. Keep the cross-runtime environment boundary
        // explicit rather than hiding it behind a global shim.
        "custom-rules/prefer-bun-apis": "off",
      },
    },
    {
      files: ["packages/design-audit/src/static-token-check.ts"],
      rules: { "no-console": "off" },
    },
    // Vite generates the default export at bundle time for `?worker` virtual module imports.
    {
      files: ["packages/app/src/lib/scoutql/monaco-setup.ts"],
      rules: { "import/default": "off" },
    },
    // A2-4 (AI-1833) shrink-only cap overrides for newly linted Scout backend
    // scripts (18 cap diagnostics across 10 files at intake; tracked in AI-1712).
    // 1 diagnostic at intake: max-lines (782)
    {
      files: ["packages/backend/scripts/discover-marketing-showcase.ts"],
      rules: { "max-lines": "off" },
    },
    // 1 diagnostic at intake: sonarjs/cognitive-complexity (19)
    {
      files: [
        "packages/backend/scripts/explore-replay/capture-guild-config.ts",
      ],
      rules: { "sonarjs/cognitive-complexity": "off" },
    },
    // 2 diagnostics at intake: complexity (31), sonarjs/cognitive-complexity (39)
    {
      files: ["packages/backend/scripts/explore-replay/curate-corpus.ts"],
      rules: {
        complexity: "off",
        "sonarjs/cognitive-complexity": "off",
      },
    },
    // 1 diagnostic at intake: sonarjs/cognitive-complexity (23)
    {
      files: [
        "packages/backend/scripts/explore-replay/curate-replay-corpus.ts",
      ],
      rules: { "sonarjs/cognitive-complexity": "off" },
    },
    // 5 diagnostics at intake: max-lines (1004), complexity (22, 30), sonarjs/cognitive-complexity (20, 28)
    {
      files: ["packages/backend/scripts/explore-replay/run-replay.ts"],
      rules: {
        "max-lines": "off",
        complexity: "off",
        "sonarjs/cognitive-complexity": "off",
      },
    },
    // 1 diagnostic at intake: sonarjs/cognitive-complexity (17)
    {
      files: ["packages/backend/scripts/explore-replay/summarize-bundle.ts"],
      rules: { "sonarjs/cognitive-complexity": "off" },
    },
    // 2 diagnostics at intake: complexity (26), sonarjs/cognitive-complexity (29)
    {
      files: ["packages/backend/scripts/explore-scenarios/scenario-run.ts"],
      rules: {
        complexity: "off",
        "sonarjs/cognitive-complexity": "off",
      },
    },
    // 3 diagnostics at intake: complexity (27), sonarjs/cognitive-complexity (38, 18)
    {
      files: ["packages/backend/scripts/outreach.ts"],
      rules: {
        complexity: "off",
        "sonarjs/cognitive-complexity": "off",
      },
    },
    // 1 diagnostic at intake: sonarjs/cognitive-complexity (24)
    {
      files: ["packages/backend/scripts/s3/scout-client-fixtures.test.ts"],
      rules: { "sonarjs/cognitive-complexity": "off" },
    },
    // 1 diagnostic at intake: sonarjs/cognitive-complexity (18)
    {
      files: ["packages/backend/scripts/s3/scout-client-fixtures.ts"],
      rules: { "sonarjs/cognitive-complexity": "off" },
    },
    ...scoutDataLintOverrides,
  ],
});
