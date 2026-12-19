# `@shepherdjerred/oxlint-config`

Shared Oxlint configuration, custom pure-AST rules, bulk suppression runner,
TypeScript Zod parse checker, and full type-aware `.astro` linting engine for
this monorepo.

## Usage

### Standard TypeScript workspace

```ts
// oxlint.config.ts
import { recommended } from "@shepherdjerred/oxlint-config";

export default recommended();
```

```json
{
  "scripts": {
    "lint": "oxlint-run . --max-warnings=0"
  }
}
```

### React + accessibility workspace

```ts
// oxlint.config.ts
import { recommended } from "@shepherdjerred/oxlint-config";

export default recommended({
  react: true,
  accessibility: true,
});
```

### Astro workspace (`.ts`/`.tsx`/`.astro` via type-aware Oxlint)

```ts
// oxlint.config.ts
import { recommended } from "@shepherdjerred/oxlint-config";

export default recommended({
  accessibility: true,
});
```

```json
{
  "scripts": {
    "lint": "astro sync && oxlint-run . --max-warnings=0"
  }
}
```

When `.astro` files exist in the linted targets, `oxlint-run` automatically
converts them via `@astrojs/astro2tsx` into an ephemeral workspace shadow
directory (`.cache/oxlint-astro-<pid>-<rand>/`), runs full `--type-aware`
Oxlint + native Rust `jsx-a11y` + `checkZodTypes` + internal 2-rule
`eslint-plugin-astro` template checks in parallel, remaps every diagnostic back
to exact `.astro:line:column` coordinates, and cleans up the shadow directory.

### Relaxing the preset

Every relaxation a workspace config makes (a rule switched off, downgraded or
given different options, an extra ignore, a rule dropped by a preset option)
is an entry under `config-suppressions` in `.quality-baseline.json`, and
`bun run check-config-suppressions` fails until it is recorded there with a
reason. A narrower glob or file list keeps the entry small.

oxlint replaces a rule's options wholesale. A config that bans more imports
spreads the preset's list into its own, or it loses the Node built-in ban:

```ts
import {
  recommended,
  restrictedNodeImportPaths,
} from "@shepherdjerred/oxlint-config";

export default recommended({
  overrides: [
    {
      files: ["src/**/*.ts"],
      rules: {
        "no-restricted-imports": [
          "error",
          { paths: [...restrictedNodeImportPaths, { name: "moment" }] },
        ],
      },
    },
  ],
});
```

## Architecture

- **Oxlint + `oxlint-tsgolint` (`oxlint-run`)**: Runs native Rust core,
  TypeScript (`typescript/*`), Unicorn (`unicorn/*`), React (`react/*`), and
  accessibility (`jsx-a11y/*`) rules alongside JS plugins (`regexp`, `sonarjs`,
  `no-secrets`, `eslint-comments`, `custom-rules`) under Node.js.
- **Typed `.astro` linting (`astro-lint`)**: Converts `.astro` files with
  `@astrojs/astro2tsx`, emits shadow `.astro.tsx` and client `.astro.__script_*.ts`
  files with a shadow `tsconfig.json` (`rootDirs: [cwd, shadowDir]`) and shadow
  Oxlint config (enabling native Rust `jsx-a11y` and disabling React-only rules),
  and remaps UTF-8 byte spans back to `.astro` line/column offsets.
- **Type-aware Zod check (`checkZodTypes`)**: Runs in parallel with Oxlint via
  a fast `ts.createProgram` pass (pre-filtered on `.parse(`) across `.ts`,
  `.tsx`, and `.astro` files to preserve 100% fidelity for
  `custom-rules/no-redundant-zod-parse`.
- **Zero suppression files**: File-based `oxlint-suppressions.json` baselines
  are retired and banned by `bun run quality-ratchet`. Fix diagnostics directly
  rather than adding baseline files.

## Rule Parity Notes

Compared against the retired `@shepherdjerred/eslint-config`:

| Category                                                                      | Status | Notes                                                                                                                                                          |
| ----------------------------------------------------------------------------- | ------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Core ESLint + `strictTypeChecked` + `stylisticTypeChecked` (96/96)            | 100%   | Native Oxlint + `oxlint-tsgolint` (pinned by `src/parity.test.ts`)                                                                                             |
| `custom-rules/*` (20 pure-AST + 2 TypeChecker)                                | 100%   | 20 pure-AST rules via `jsPlugins` (incl. `require-windows-hide`); `no-redundant-zod-parse` & `zod-schema-naming` via parallel `ts.createProgram` `TypeChecker` |
| `import/*` recommended + TypeScript (9/9, incl. `import/no-duplicates`)       | 100%   | Native Rust Oxlint `import` plugin                                                                                                                             |
| `sonarjs/cognitive-complexity`, `regexp/*`, `no-secrets`, `eslint-comments/*` | 100%   | Loaded via Oxlint `jsPlugins`                                                                                                                                  |
| `react/*` + React Hooks + `jsx-a11y/*` (23/23) + `.astro` (7/7 + typed)       | 100%   | Native Rust Oxlint across `.tsx`, `.jsx`, and `.astro` (`@astrojs/astro2tsx`), plus internal 2-rule `eslint-plugin-astro` pass                                 |
| `unicorn/*` reviewed policy (127/127)                                         | 100%   | Native Rust Oxlint + 6-rule `src/plugins/unicorn-extra.ts` `jsPlugin` shim                                                                                     |
