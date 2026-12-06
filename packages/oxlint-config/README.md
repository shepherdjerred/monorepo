# `@shepherdjerred/oxlint-config`

Shared Oxlint configuration, custom pure-AST rules, bulk suppression runner,
TypeScript Zod parse checker, and Astro template ESLint bridge for this monorepo.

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

### Astro workspace (`.ts`/`.tsx` via Oxlint + `.astro` via untyped ESLint)

```ts
// eslint.config.astro.ts
import { astroLintConfig } from "@shepherdjerred/oxlint-config/astro";

export default astroLintConfig();
```

```json
{
  "scripts": {
    "lint": "oxlint-run ."
  }
}
```

When `eslint.config.astro.ts` is present in the workspace and `.astro` files
exist, `oxlint-run` automatically runs the bundled untyped ESLint binary on
`**/*.astro` in parallel with Oxlint (workspaces do not need `eslint` in
`devDependencies`).

## Architecture

- **Oxlint + `oxlint-tsgolint` (`oxlint-run`)**: Runs native Rust core,
  TypeScript (`typescript/*`), Unicorn (`unicorn/*`), React (`react/*`), and
  accessibility (`jsx-a11y/*`) rules alongside JS plugins (`regexp`, `sonarjs`,
  `no-secrets`, `eslint-comments`, `custom-rules`) under Node.js.
- **Type-aware Zod check (`checkZodTypes`)**: Runs in parallel with Oxlint via
  a fast `ts.createProgram` pass (pre-filtered on `.parse(`) to preserve 100%
  fidelity for `custom-rules/no-redundant-zod-parse`.
- **Suppressions (`oxlint-suppressions.json`)**: Enforces exact per-`(file, rule)`
  error counts, failing on both regressions (`actual > expected`) and stale
  suppressions (`actual < expected`). Supports `--suppress-all` and
  `--prune-suppressions`.

## Rule Parity Notes

Compared against the retired `@shepherdjerred/eslint-config`:

| Category                                                                      | Status | Notes                                                                                                                                                                                                                                    |
| ----------------------------------------------------------------------------- | ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Core ESLint + `strictTypeChecked` + `stylisticTypeChecked`                    | 100%   | Native Oxlint + `oxlint-tsgolint`                                                                                                                                                                                                        |
| `custom-rules/*` (18 original + 2 migrated)                                   | 100%   | 19 pure-AST rules via `jsPlugins`, `no-redundant-zod-parse` via parallel `ts.createProgram`                                                                                                                                              |
| `naming-convention`, `no-relative-packages`, `no-restricted-syntax`           | 100%   | Implemented as pure-AST rules under `custom-rules/*`                                                                                                                                                                                     |
| `sonarjs/cognitive-complexity`, `regexp/*`, `no-secrets`, `eslint-comments/*` | 100%   | Loaded via Oxlint `jsPlugins`                                                                                                                                                                                                            |
| `react/*` + React Hooks + `jsx-a11y/*`                                        | ~96%   | Native Oxlint; `.astro` templates retain full `eslint-plugin-astro` + `eslint-plugin-jsx-a11y`                                                                                                                                           |
| `unicorn/*`                                                                   | ~94%   | 7 low-signal rules not yet implemented in Oxlint (`dom-node-dataset`, `expiring-todo-comments`, `isolated-functions`, `no-unnecessary-polyfills`, `prefer-simple-condition-first`, `prefer-switch`, `prefer-unicode-code-point-escapes`) |
