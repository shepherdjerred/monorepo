import { recommended } from "@shepherdjerred/oxlint-config";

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
  extraIgnores: ["**/src-tauri/target/**/*", "oxlint.config.ts"],
  react: true,
  accessibility: true,
  customRules: {
    reactRules: false,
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
    // Structured logging in backend (excluding tests)
    {
      files: ["packages/backend/**/*.ts"],
      rules: { "custom-rules/prefer-structured-logging": "error" },
    },
    {
      files: [
        "packages/backend/**/*.test.ts",
        "packages/backend/**/*.integration.test.ts",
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
    // Large test file (1723 lines, test files have 1500 line limit).
    // Grew past the previous 1700 override after the Season-table and
    // per-competition CRON feature merges added new mocks/test cases.
    {
      files: ["packages/data/src/model/competitions/competition.test.ts"],
      rules: { "max-lines": ["error", { max: 1800 }] },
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
  ],
});
