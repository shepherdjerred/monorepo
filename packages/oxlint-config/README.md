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

### Rules on probation

A rule with too many existing findings to fix in one change is not added to the
preset as `warn`: a warning fails in workspaces that lint with
`--max-warnings=0` and is ignored in the rest. It goes on probation instead. The
root lint ratchet (`bun run lint-ratchet`, `scripts/tools/lint-ratchet.ts`)
enables only the probation rules, lints the whole tree from the repository root,
and holds each rule's per-file count to `.lint-ratchet-baseline.json`. A
probation rule is never set in `recommended()` or in a workspace config; when
its count reaches zero, one change adds it to the preset as an error.

No preset rule is set to `warn`; `src/severity.test.ts` fails if one is.

`jsx-a11y/no-autofocus` and `jsx-a11y/media-has-caption` are on probation for
TypeScript files. The ratchet does not read `.astro`, so `astroJsxA11yRules`
keeps both as errors there.

`custom-rules/no-use-effect` is on probation: it counts every call of
`useEffect`, `useLayoutEffect` and `useInsertionEffect` imported from `react`
(named, aliased, or through the default or namespace import). An effect is
allowed, but adding one fails the ratchet until
`bun run lint-ratchet --update --allow-increase=custom-rules/no-use-effect`
records it, and removing one fails until `bun run lint-ratchet --update` lowers
the count.

`custom-rules/no-render-phase-updates` is on probation: it counts state updates
and scheduled work in the render of a component (PascalCase, or wrapped in
`memo` or `forwardRef`) or a hook (`use*`). A state update is a call of the
second element of `useState` or `useReducer`, whatever it is named; scheduling is
`queueMicrotask`, `setTimeout`, `setInterval`, `requestAnimationFrame` or
`requestIdleCallback`. The bodies of `useMemo` and of state initialisers run
during render and count; event handlers, effects and other callbacks do not.
Every update counts, including React's documented form that compares a previous
value kept in state, because `react/set-state-in-render` reports only
unconditional ones. An update made through a local helper function or a setter
received as a prop is not seen.

Four native render-purity rules are on probation too. `react/refs` reports a ref
read or written during render and is not in the preset at all.
`react/immutability`, `react/purity` and `react/set-state-in-effect` are errors
in `.tsx` files of workspaces with `react: true`; the ratchet also counts them
in `.ts` files, where most hooks live, and in workspaces without the React
rules. Because they ship with oxlint, a change to this package's `package.json`
judges the whole tree.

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
