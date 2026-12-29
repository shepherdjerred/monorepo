# @shepherdjerred/architecture

Shared [dependency-cruiser](https://github.com/sverweij/dependency-cruiser)
harness for enforcing module boundaries inside a package.

Every consuming package gets one universal rule — **no runtime import cycles** —
and may declare additional **layer boundaries** and **module owners**. Rules are defined once, in
TypeScript, and the negative-fixture rules used to prove they can fail are
_derived_ from that same definition rather than restated.

## Adding the baseline check to a package

1. Add the dependency:

   ```jsonc
   // package.json
   "devDependencies": { "@shepherdjerred/architecture": "workspace:*" }
   ```

2. Extend the `lint` script:

   ```jsonc
   "lint": "eslint . && check-architecture"
   ```

3. Add an `architecture.config.ts` at the package root, even with no
   boundaries to declare:

   ```ts
   import { defineArchitecture } from "@shepherdjerred/architecture";

   export default defineArchitecture({});
   ```

That is the whole opt-in. `check-architecture` cruises `src/`, enforces
`no-circular`, and **fails when it finds no modules at all** — a rule set that
inspects nothing reads as a green check, which is worse than no check.

The harness itself treats the config file as optional, but the repository does
not: `compliance-check` requires all three steps in every workspace with a
`tsconfig.json`. Workspaces that were not opted in when that requirement landed
are listed, with a reason, in
`scripts/checks/compliance/architecture-allowlist.json`. The list only shrinks:
opting a workspace in means deleting its entry in the same change, and a
workspace that is not on the list cannot be added to it.

## Declaring layer boundaries

Add an `architecture.config.ts` at the package root, and expose it to the
meta-test with a subpath import (`"#architecture": "./architecture.config.ts"`
in the package's `imports`, since parent-relative imports are banned):

```ts
import { defineArchitecture } from "@shepherdjerred/architecture";

export default defineArchitecture({
  boundaries: [
    {
      name: "workflows-do-not-import-activity-implementations",
      comment:
        "Workflow code runs in a deterministic sandbox; importing an activity " +
        "implementation drags its I/O into that sandbox.",
      from: "workflows",
      to: ["activities"],
    },
  ],
});
```

| Field              | Meaning                                                                            |
| ------------------ | ---------------------------------------------------------------------------------- |
| `name`             | dependency-cruiser rule name; appears verbatim in violation output                 |
| `comment`          | why the boundary exists; printed next to every violation                           |
| `from`             | directory under the source root the rule applies from                              |
| `to`               | directories under the source root that `from` may not depend on                    |
| `tests`            | optional: `"exempt"` lets the layer's `*.test.*` and `*.spec.*` files import `to`  |
| `typeImports`      | optional: `"exempt"` lets the layer use `import type` on `to`, but no value import |
| `sourceRoot`       | top-level: directory to cruise (default `src`)                                     |
| `sourceRoots`      | top-level: two or more directories to cruise as one graph, instead of `sourceRoot` |
| `tsConfigFileName` | top-level: tsconfig used to resolve and transpile (default `tsconfig.json`)        |

Layer paths are restricted to `kebab-case` segments, so a layer path can never
inject regular-expression syntax into a generated rule.

### A layer only tests may import

When only a layer's tests need another layer, allow it in the layer's own rule
and refuse it to product code with a second boundary:

```ts
boundaries: [
  { name: "lake-is-low", comment: "…", from: "lake", to: ["web", "bot"] },
  {
    name: "lake-tests-only",
    comment: "The tests check that a writer agrees with the lake's columns.",
    from: "lake",
    to: ["writer"],
    tests: "exempt",
  },
],
```

Only the file name decides what a test is: `*.test.*` or `*.spec.*`. A helper
such as `rows.test-fixtures.ts` is held to the rule. A layer that is allowed for
tests but has no such second boundary is allowed for product code too; the
harness cannot tell that from intent.

### Types without values

`typeImports: "exempt"` refuses every import that loads the target and allows
those that only name its types. A Temporal workflow is the use case: it must not
load an Activity implementation, but `proxyActivities` needs the type.

```ts
{
  name: "workflows-do-not-load-activities",
  comment: "Loading an Activity would run its imports in the workflow sandbox.",
  from: "workflows",
  to: ["activities"],
  typeImports: "exempt",
},
```

`import type`, `export type` and an `import("./x").T` type are allowed. An inline
`import { type A } from "./x"` is refused, because under `verbatimModuleSyntax`,
which this repository sets, the statement stays and loads the module. See
[How a type import is recognised](#how-a-type-import-is-recognised).

An exemption that cannot have an effect is refused: another boundary from the
same layer, or from a parent of it, that forbids the same target without the
exemption would win anyway.

### Every module has a layer

Once a package declares a boundary, `check-architecture` fails a module under
its source root that no rule covers. A layer is any path a boundary names in
`from` or `to`; there is no separate list of layers to keep in step. A module is
covered when it is

- in a layer that has a rule about its own imports (it is a boundary's `from`),
- in a layer that every other layer is forbidden to import, as for a CLI's
  command layer, or
- an owner's `module`, because that rule names every importer.

A package with no boundaries is not checked, so a small one does not have to
invent layers. Tests (`*.test.*`, `*.spec.*`, `__tests__/`), `.d.ts` files and
`generated/` directories need no layer.

To fix a failure, do one of:

- move the module into a layer's directory;
- add a boundary `from` its directory or file stem, with what it may not import.
  `config` covers both `config.ts` and `config/`;
- for an entry point such as `index.ts`, add an [owner](#modules-with-a-fixed-set-of-importers)
  with the files that may import it, or none.

Each new rule needs its fixture. Two mistakes always fail: a layer path that
matches no file, and a layer that holds every module and so separates nothing.

Gaps that existed when the rule landed are recorded in the package's
`architecture-gaps.json`:

| Field               | Meaning                                                                                       |
| ------------------- | --------------------------------------------------------------------------------------------- |
| `unassignedModules` | modules in no layer                                                                           |
| `openLayers`        | layers that some boundary names in `to`, but that may import anything and that others may use |

The file only shrinks. An entry whose gap is closed fails until
`bun run check-architecture --write`, run in the package, removes it, and the
last removal deletes the file. `--write` never adds an entry, and
`compliance-check` refuses one that the change base did not have, so a renamed
module needs a layer too.

The file sits in the package, not in one repository-wide list, so that the
package's own `lint` hashes it and a change to it selects that package alone.

### Several source roots

A package whose modules sit in more than one directory lists them in
`sourceRoots` instead of setting `sourceRoot`:

```ts
export default defineArchitecture({
  sourceRoots: ["scripts", "tests", "tools"],
  boundaries: [
    {
      name: "tools-do-not-import-tests",
      comment: "A tool must run without the test harness.",
      from: "tools",
      to: ["tests/e2e"],
    },
  ],
});
```

- **The roots are one graph.** A cycle from `tools/` through `tests/` and back
  is reported, which separate cruises of each directory would miss.
- **Layer, group and owner paths start at the package root**, so each one names
  its source root: `tests/e2e`, not `e2e`. A root is itself a valid layer. A
  path in none of the roots is refused, because `e2e` could mean a directory in
  any of them. With a single `sourceRoot`, paths stay relative to that root.
- **Every root has to exist and hold a module.** Renaming or emptying one fails
  the check instead of dropping it from the graph.
- **Roots may not repeat or contain one another**, and a definition with both
  `sourceRoot` and `sourceRoots` is refused.
- **Files at the package root are not covered.** A source root is a directory.

### Nested workspaces

A workspace inside a source root is part of its parent's graph. `homelab`
cruises `src/`, so it covers `src/cdk8s` as well, and it is the only check that
sees a cycle between the two: the nested workspace's own check stops at its own
tree. A parent like that needs two more things:

- **Its `lint` task runs after the nested workspace's `build`**, which may
  delete and rewrite files during the walk.
- **An entry in `scripts/ci/undeclared-readers.ts`**, unless the parent depends
  on the nested workspace. Without it a pull request that touches only the
  nested workspace does not select the parent's check.

### Nested layers

A layer may be a nested directory — `lib/amazon` as well as `amazon`. That
exists so a package whose layers do not sit directly under the source root does
not have to narrow `sourceRoot` to reach them: monarch's vendor adapters live
in `src/lib/`, and setting `sourceRoot: "src/lib"` would take `src/index.ts`
out of the always-on cycle check.

**`lib` and `lib/amazon` may both have a boundary, and they add up.** A file in
`lib/amazon` is held to both, so a nested boundary can only be stricter. One
layer may also have several boundaries.

**A boundary may not target a layer that contains its own source**, or one inside
it. A layer path becomes an anchored directory pattern, so a boundary
from `lib/amazon` targeting `lib` would generate `to: ^src/(lib)/` — which
every import _inside_ `src/lib/amazon/` matches, reporting ordinary same-layer
imports as cross-layer violations. Targeting both a layer and its descendant is
refused for the same reason it reads wrong: the wider target already covers the
narrower one.

[Fixtures](#proving-the-rules-are-not-vacuous) of layers that nest, or whose
names start alike (`explore` and `explore-match`), are named after their rules.

### Mutually independent layers

Some relationships are horizontal. Monarch's seven vendor adapters have no
ordering among them; the requirement is only that none reaches into another.
Writing that as a hand-maintained 7×6 matrix states one architectural idea as
seven unrelated rules, and nothing then keeps the matrix symmetric when an
eighth vendor arrives.

```ts
export default defineArchitecture({
  isolatedGroups: [
    {
      name: "vendor-adapters-are-self-contained",
      comment: "Reading another vendor's modules couples two deep paths.",
      layers: ["lib/amazon", "lib/apple", "lib/venmo"],
    },
  ],
});
```

| Field     | Meaning                                                                                |
| --------- | -------------------------------------------------------------------------------------- |
| `name`    | prefix for the generated rule names (`<name>-<flattened layer>`)                       |
| `comment` | why the members must stay independent; applied to every generated rule                 |
| `layers`  | the mutually independent layers; at least two, and each needs its own negative fixture |

A group expands into ordinary boundaries during resolution, so rule generation,
fixture derivation and the coverage guard see one flat list and know nothing
about how a boundary was declared. A generated name colliding with a
hand-written boundary is caught by the same duplicate-name check as any other
collision.

### Modules with a fixed set of importers

A boundary names a layer and what it may not import. Sometimes the constraint
belongs to the imported module instead: a class that wires a whole service
together should be imported by the composition roots and by nothing else.
Expressed as boundaries, that needs one rule per other layer, and a file outside
every layer escapes all of them. `owners` states it from the module's side, so
every file not named is refused, including files added later:

```ts
export default defineArchitecture({
  owners: [
    {
      name: "store-at-composition-roots",
      comment: "Take the narrow interface you need instead of the whole store.",
      module: "infrastructure/store",
      allowedFrom: ["main", "server"],
    },
  ],
});
```

| Field         | Meaning                                                                                                        |
| ------------- | -------------------------------------------------------------------------------------------------------------- |
| `name`        | dependency-cruiser rule name; also names the fixture                                                           |
| `comment`     | why the importers are restricted; printed next to every violation                                              |
| `module`      | the owned file stem or directory under the source root, in the same `kebab-case` form as a layer               |
| `allowedFrom` | layers, file stems or exact files that may import it (default none); the module's own files are always allowed |
| `tests`       | `"enforced"` (default), or `"exempt"` to let `*.test.*` and `*.spec.*` files import the module from anywhere   |

- **The rule passes or fails.** There is no list of tolerated violations. Move
  the existing importers first, then declare the owner.
- **`infrastructure/store` covers** `infrastructure/store.ts`,
  `infrastructure/store.test.ts` and everything in `infrastructure/store/`. It
  does not cover `infrastructure/store-context.ts`.
- **An `allowedFrom` entry with an extension is one exact file.** The stem
  `match/intent` also allows `match/intent.ts`; the entry
  `match/intent.test-fixtures.ts` allows only that file. A file that does not
  exist fails, and so does one that another entry already covers.
- **Only direct imports count.** An allowed importer that re-exports the module
  hands it to its own importers, and the rule does not see that.
- **Only files under the source root are cruised**, so a test in a separate
  `test/` directory is never held to the rule.

An `allowedFrom` entry that contains the module, or sits inside it, is refused,
and so is a rule name already used by a boundary or another owner.

### First: does the package have layers to name?

`from` and `to` are directories under the source root, so a package
whose `src/` is flat has nothing to declare. Grouping it is the real work, and
filename prefixes are not a reliable guide to how — in the PR fleet controller
the two most-depended-on modules were both filed under a prefix that belonged
to a layer above them. Group by the import graph, land that move on its own,
then add the boundaries on top.

## Proving the rules are not vacuous

A rule is only worth having if it can fail. Each package that declares
boundaries or owners commits one deliberate violation per rule under
`architecture-fixtures/`, and runs a meta-test. A fixture is named in one of two
ways:

- **After its rule**: `<rule-name>.ts`, or `<rule-name>.<what-it-does>.ts`. This
  always works.
- **By prefix**: `<from-layer>-<what-it-does>.ts` for a boundary, with `/` in the
  layer written as `-`, and `owned-<owner-name>-<what-it-does>.ts` for an owner.
  This works while the prefix fits one rule. `explore-match-imports-http.ts` fits
  both `explore` and `explore-match`, so it is refused until it is named after
  its rule.

```ts
import { describe, expect, it } from "vitest";
import {
  cruiseArchitectureFixtures,
  expectedFixtureRuleNames,
} from "@shepherdjerred/architecture";
import architecture from "#architecture";

describe("architecture boundaries", () => {
  it("rejects a committed negative fixture for every declared boundary", async () => {
    const result = await cruiseArchitectureFixtures({
      packageRoot,
      definition: architecture,
    });
    expect(result.violatedRuleNames).toEqual(
      expectedFixtureRuleNames(architecture),
    );
    expect(result.errorCount).toBe(result.fixtureFiles.length);
  });
});
```

`cruiseArchitectureFixtures` throws — before it cruises anything — when a
boundary or owner has no fixture, or when a fixture fits no rule or several. Adding a rule
without evidence that it bites fails the suite.

### Wiring checklist

Fixtures break an architecture rule on purpose. Three tools have to handle that:

| Concern    | What is needed                                                                                                                                                                 |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Oxlint     | Nothing. Fixtures are linted like other code, so import the target through a `#` subpath import; `no-parent-imports` refuses `../src/...`.                                     |
| TypeScript | The fixture directory must not be compiled. Packages with an explicit `include` already exclude it; a package without one needs `"exclude": ["architecture-fixtures"]`.        |
| Meta-test  | Put it where the package's `test` script **and** its `ci-tests.json` steps actually look, and reach the config through `#architecture`. **Verify, do not assume** — see below. |

A meta-test that is never discovered is the same failure this harness exists to
prevent, one level up: the suite stays green while proving nothing. Several
packages select test directories explicitly rather than using Vitest's default
include — toolkit runs only `test/*` plus `scripts`, so a meta-test under
`src/` is silently skipped. Confirm discovery against the _exact_ selectors
both the local script and the CI manifest use:

```bash
bunx vitest --config ../../vitest.config.ts list <the package's test args> \
  | grep architecture-boundaries
```

A package whose ESLint uses `projectService.allowDefaultProject` (an explicit
per-file list) also has to add the meta-test to that list — and, since these
rules are usually satisfied by moving modules, remember that relocating an
existing test file means editing its entry there too. ESLint fails with a
parsing error rather than a missing-file error, so the cause is not obvious.

## Measuring a package

`cruiseModuleGraph({ packageRoot, definition })`, from
`@shepherdjerred/architecture/measure`, returns the import graph the
check would judge, as `modules` and unique `edges`, with no rules applied and
without `generated/` directories. Several `sourceRoots` give one graph, and a
missing or empty one throws. The repository's system budgets
(`bun run check-system-budgets`, described in the wiki page "Why module
boundaries are a lint gate") count from it. It throws when dependency-cruiser
cannot load its TypeScript extractor, because the fallback parser finds slightly
fewer edges and the counts would not match the committed ones.

The source budget passes its test filename pattern as `testFileSuffix`.
For a single source root, the scan can then skip imports in tests because
the budget counts an edge only when both files are source modules. It
checks the full graph if filtering leaves no script, or if the package
declares several roots. This preserves the distinction between an empty
root and one containing only tests. Architecture checks still inspect tests.

## Design notes

- **Rules are derived, never duplicated.** `sourceRules()` and `fixtureRules()`
  are built from the same boundaries and owners, differing only in `from`. A
  fixture cannot drift away from the rule it proves.
- **Rules apply to every edge kind, including `import type`**, unless a boundary
  sets `typeImports: "exempt"`. Prefer moving a type that two layers share into a
  module both may import.
- **`no-circular` only matches cycles in which every edge is eager.** A cycle
  closed by an `await import()` inside a function body resolves long after
  every module has initialised, so it cannot make initialisation order
  significant. That exclusion also keeps the rule satisfiable: a module that is
  itself registered but needs the complete registry cannot import it eagerly,
  so deferring that edge is the fix, not the defect. It was measured against
  the repository before adoption — it clears only cycles their authors had
  already deferred on purpose, and rescues none of the genuinely tangled ones.
- **`.venv` directories are skipped**, like `node_modules`: they hold
  third-party code, and a concurrent `uv run` may rewrite one during the walk.
- **Each cruise is scoped to its own package.** Under Bun's isolated linker a
  `workspace:*` dependency resolves through a symlink into a sibling source
  tree, so without scoping a package would be failed by its dependencies'
  cycles — which those packages' own checks already own.
- **Programmatic, not the `depcruise` CLI.** Driving `cruise()` from Bun keeps
  the whole configuration in type-checked TypeScript, with no `.cjs` config
  files and no CommonJS/ESM interop.

## How a type import is recognised

dependency-cruiser has a `type-only` label for an edge. The harness does not use
it, for two reasons:

- **It can be missing.** It comes from the TypeScript extractor, which loads only
  when the `typescript` that dependency-cruiser resolves is in its range. Under
  Bun's isolated linker that is the flat fallback in
  `node_modules/.bun/node_modules/typescript`, and which version wins it depends
  on the whole install.
- **It can be wrong.** `import run, { type Options } from "./x"` is labelled
  type-only, although it loads the module.

So the cruise reports every edge, and for a boundary with
`typeImports: "exempt"` the harness reads the importing file with Bun's own
parser and drops the violation only if the file does not load the target
(`src/type-imports.ts`). The answer is the same on every install.

`tsPreCompilationDeps` is `true` so that `import type` edges stay in the graph
whether or not the extractor loads, and a local run and CI report the same
cycles.
