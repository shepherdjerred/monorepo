---
title: Why module boundaries are a lint gate
description: The reasoning behind enforcing import cycles and layer boundaries with dependency-cruiser, why some edges are deliberately exempt, why every rule has to prove it can fail, and why size, suppressions and coverage are ratchets.
sidebar:
  order: 8
---

Layering only survives if something mechanical enforces it. A convention that
lives in a README decays the first time a deadline meets a convenient import,
and it decays invisibly — nothing goes red, the code just slowly stops having
the shape its authors described. So the monorepo enforces module boundaries the
same way it enforces types: as part of `lint`, in every TypeScript workspace.

The enforcement runs on
[dependency-cruiser](https://github.com/sverweij/dependency-cruiser), driven by
a shared workspace package, `@shepherdjerred/architecture`.

## Two different rules, one mechanism

**No eager import cycles** applies everywhere and needs no configuration. A
cycle of eager runtime imports makes module initialisation order significant:
whichever module the runtime happens to reach first sees a half-built version
of the other. The symptom is an `undefined` that appears only under a particular
entry point, which is a miserable class of bug to chase.

**Layer boundaries** are per-package and describe intent that no general rule
could infer — that a domain model must not reach for a database, that workflow
code must not import an activity implementation, that browser code must not
import server runtime. These have to be declared, because only the package's
authors know where its seams are.

Both come out of the same rule generator, so a package that wants only the
universal rule adds a dependency, one clause to its `lint` script and an
`architecture.config.ts` that declares no boundaries. The harness would run
without that file; the repository requires it so that every adopter is found
the same way and the file is already there when its first boundary arrives.

## Deferred imports are exempt from the cycle rule

The cycle rule matches only cycles in which _every_ edge is an eager import.

An `await import()` inside a function body resolves at call time, long after
every module has finished initialising, so it cannot make initialisation order
significant. It is also the _sanctioned_ way to break a registry cycle: a module
that is itself registered, but that needs to look up the complete registry,
cannot import that registry eagerly — the registry does not exist yet. Flagging
the deferral as the defect would leave no way to comply with the rule.

That exemption is the kind of decision that quietly becomes a loophole, so it
was measured rather than argued. Across the packages under enforcement it clears
only cycles whose authors had already deferred them on purpose, with comments
explaining why, and rescues none of the genuinely tangled ones.

## A boundary can allow types and refuse values

By default a boundary holds for every edge kind, `import type` included. That
gives a useful design rule: a type that two layers both need is a shared type,
and belongs in a module both may import. In practice a contract moves out of the
module that produces it and into the shared layer, which is where a reader would
look for it anyway.

Some types cannot move. A Temporal workflow needs the type of its Activities for
`proxyActivities`, and that type is the type of the implementation. What must not
happen is that the workflow loads the implementation into its sandbox. A boundary
with `typeImports: "exempt"` says exactly that.

The exemption took care to build, because dependency-cruiser's own `type-only`
label cannot carry it. The label is missing when the TypeScript version that the
tool finds is out of its range, and that version depends on the whole install, so
the same rule could pass in a long-lived worktree and fail in CI. It is also
wrong for `import run, { type Options } from`, which loads the module. The harness
asks a different question of a source it controls: it reads the importing file
with Bun's parser and checks whether the file loads the target. Anything that
might load it counts as loading it, including the inline
`import { type A } from`, which `verbatimModuleSyntax` keeps as a statement.
`packages/architecture/src/type-imports.ts` holds this.

## Rules are defined once, and have to prove they bite

The first version of this, in the alert dashboard, kept the real rules in one
file and a mirrored copy of them — re-scoped to point at deliberately broken
fixture files — inside a test. The mirror existed for a good reason: a rule that
cannot fail is worse than no rule, because it reads as a passing check. But two
hand-synced copies of the same intent is precisely the duplication that goes
stale, and a stale mirror proves nothing about the rule it claims to prove.

The shared harness derives the fixture rules from the same boundary list the
real check uses, changing only which directory they apply _from_. A fixture
cannot drift away from the rule it proves, because there is only one rule.

Non-vacuity is enforced rather than assumed, in three places:

- The check fails when the cruise inspected zero modules. A rule set that looks
  at nothing is the failure mode that looks most like success.
- A boundary declared without a matching negative fixture fails the package's
  meta-test before anything is cruised.
- A fixture that proves no boundary fails it too, so deleting a rule leaves
  evidence behind rather than silently orphaning a file.

A fixture that could prove two rules is refused as well. Fixtures used to be
matched by the start of their name, so two layers such as `explore` and
`explore-match`, or a directory and a module in it, could not both have a rule:
one fixture would have seemed to prove both. The harness refused such a config,
and the cost was real, because Scout's `league`, `temporal` and `scout-client`
stayed without a rule. Now a fixture can carry the name of its rule, and only a
file name that fits several rules is refused.

## A nested boundary adds, and an exemption must count

A directory can have a boundary while a module in it has its own. The file is held
to both. The alternative, where the inner rule replaces the outer one, would let
someone loosen a layer by adding a rule to it, and the outer rule would then say
something that is no longer true.

Tests need more than the code they test. A test of the report lake checks that a
writer agrees with the lake's columns, so it imports the writer; the lake must
not. When a rule could not tell the two apart, the layer had to be allowed for
both. `tests: "exempt"` on a boundary refuses it to product code only.

Each exemption can be cancelled by accident: a stricter boundary elsewhere forbids
the same import, and the exemption then does nothing while reading as permission.
`resolveArchitecture` refuses that config and names both rules.

## Not every boundary is a layer

"Layer" implies an ordering — this is below that, so the arrows point one way.
Plenty of real boundaries have no ordering at all. Monarch's deep paths are the
clearest case: seven directories, one per merchant, each owning that merchant's
fetch, parse, match and classify pipeline. None of them is beneath another.
What matters is only that none reaches sideways into another, because a matcher
that learns a second vendor's shape stops being independently replaceable, and
a change to one parser silently becomes a change to two deep paths.

That is expressible as a matrix of ordinary one-way rules, and the first
instinct is to write it that way. The problem is not the typing. It is that
seven directories yield forty-two clauses which state one idea as forty-two
unrelated facts, and nothing holds them symmetric: the day an eighth vendor
arrives, someone adds it to six lists and forgets the seventh, and the gap is
invisible because every rule that remains still passes. The
[definition resolver](https://github.com/shepherdjerred/monorepo/blob/c7c461d8bc2251c021877b3273e1404c536e0729/packages/architecture/src/definition.ts)
takes the idea itself — a set of siblings, none of which may depend on another
— and generates the matrix from it. The declaration cannot be asymmetric,
because there is nothing in it to get out of step.

Each generated rule still has to earn its keep the same way a hand-written one
does, with its own committed fixture proving it can fail. The
[fixture-rule generator](https://github.com/shepherdjerred/monorepo/blob/c7c461d8bc2251c021877b3273e1404c536e0729/packages/architecture/src/rules.ts)
derives that proof from the same definition. Deriving the rules does not derive
the evidence.

`cruiseArchitectureFixtures()` in `packages/architecture/src/cruise.ts` performs
all three checks. A package's meta-test then asserts
`errorCount === fixtureFiles.length`, which is what stops one fixture from
standing in for several boundaries.

## Some modules restrict who may import them

A boundary is written from the importer's side: this layer may not reach that
one. That is the wrong side for a module whose problem is popularity. A class
that wires a whole service together is meant for the composition roots, but it is
also the easiest thing for any other file to import, because it already has
everything. Each such import is reasonable alone, and together they make the
class impossible to split.

Boundaries can only approximate this. They need one rule for every other layer,
and a new layer, or a file outside every layer, is permitted until someone
remembers to add it. The `owners` rule in `defineArchitecture` is written from the
module's side. It names the module and the few places that may import it, and
everything else is refused, including files that do not exist yet.

It has no list of tolerated violations. A count that shrinks over time suits a
rule with hundreds of findings across the repository; one module in one package
has few enough importers to move first. An owner is therefore declared after the
last stray import is gone, and it keeps that state.

The rule sees direct imports only. An allowed importer can re-export the module
and defeat it, so an entry in `allowedFrom` is a decision to trust that file. A
stem trusts every file that extends it, so allowing `intent-retirement` for its
test fixtures also trusted the product module. An entry with an extension names
one file, and fails when that file is gone.

Each owner needs its own negative fixture, checked in the same way as a boundary's.
Because the fixture has to reach the real module, renaming the module without
updating the rule fails the meta-test instead of leaving a rule that matches
nothing.

## Some concepts have one owner in the whole repository

An import rule sees edges between modules of one package. Some duplication has
no edge to see: a call to `timingSafeEqual`, a function that sorts object keys
at every depth, a `new Hono()` in a console. Each copy is short and looks
harmless, yet a comparison that leaks timing or two serialisers that order keys
differently is a real fault, and nobody reviews the tenth copy as carefully as
the first.

`bun run check-single-owners` (`scripts/checks/single-owners/`) finds these
concepts in every tracked TypeScript and JavaScript file. It reads the syntax
tree and matches the shape of the code, not a name, because many of the key
sorters are not called anything like "canonical". Tests and `sandbox/` are left
out.

The copies that already existed are listed in `config/single-owners.json`. The
list shrinks: a copy it does not hold fails, and so does an entry whose copy is
gone, until `--write` lowers or removes it. An entry allows a number of
occurrences in one file. It holds no line numbers and no total, so an unrelated
edit to a listed file changes nothing, and two changes that each remove a copy
combine cleanly.

A new copy is sometimes right, such as in a script that cannot import a
package. Its entry is written by hand, and the check refuses a reason that the
merge base already used for that rule, so the starting entries' shared reason
cannot be pasted onto a new one. The reviewer reads the argument in the diff.

One rule serves a migration. `BUGSINK_DSN` is being renamed to `ERRORS_DSN`, and
a service that reads only the old name would go silent when its chart stops
emitting it. `legacy-errors-dsn` therefore fails any use of an old name as a
value outside the shared resolvers, and any schema that lists an old name
without the new one. It leaves with the fallback.

The check has limits. It does not see a secret compared with `===`, which looks
like any other comparison, nor two functions that sort keys by calling each
other, nor other languages. It covers raw Hono apps only in the packages the
console standard names.

## A rule needs a shape to point at

Boundaries are path-prefix rules, so a package needs directories before it can
declare one. `sourceRules()` in `packages/architecture/src/rules.ts` builds each
pattern from the layer's directory path. `LAYER_PATH` in
`packages/architecture/src/definition.ts` restricts that path to one or more
kebab-case segments, so a nested layer such as `lib/amazon` is allowed and the
generated regular expression stays literal.

The consequence decides what adopting the harness costs. A package whose source
root is flat cannot express a single boundary, because no rule has a directory
to name. Grouping the modules is then the real work, and the rules are the easy
part that follows.

Two properties of that grouping are worth knowing before starting.

The first is that filename prefixes are a poor guide to it. Group by the import
graph instead. A module named for the layer above it is common, and it stays
invisible until something forces the question.

The second is that a module outside every layer directory is governed by
nothing. It matches no `from` pattern and no `to` pattern, so it can import
freely and be imported freely while every declared boundary still passes. The
next section is about that.

## A package that declares layers covers every module

Boundaries describe the directories someone thought of. The file added next to
them later escapes, and nothing says so. When this rule landed, 25 of 119
workspaces declared boundaries, and 21 of those had modules in no layer: 455
modules, 121 of them in media.

So once a package declares one boundary, `check-architecture` fails any module
that no rule covers. A package with no boundaries is left alone. It makes no
claim about its structure, and asking a ten-file package for layers would only
produce meaningless ones.

What counts as covered matters more than the count. A layer named only as a
target has a rule about who may import it and none about what it may import.
Media's `infrastructure` was in that position: `domain` could not reach it, and
it could reach anything. If that were enough, adding a directory name to any `to`
list would silence the check. A layer therefore needs a rule of its own, or has
to be closed to every other layer, which is what an entry point looks like. An
`owners` entry also covers its module, because it names every importer. A layer
that matches no file, or that holds every module, is refused outright. The first
of these found a Scout rule that had checked nothing since its file moved.

The gaps that were not cheap to close are recorded in each package's
`architecture-gaps.json`, by module path and layer name. A new gap fails, and so
does an entry whose gap is closed, until `check-architecture --write` removes it.
`compliance-check` compares the file with its copy at the change base and refuses
an added entry. That comparison reads git history, so it cannot be part of a
cached `lint`.

Unlike the repository's other shrinking lists, this one is split per package.
Every workspace's `lint` depends on what it reads: one shared file would rerun
the lint of every workspace whenever a media file was deleted, and a file at the
repository root belongs to no workspace, so a change to it would select none.

One escape remains. A package that deletes all its boundaries is no longer
checked. That is visible in the diff of its `architecture.config.ts`, and its
`architecture-gaps.json` fails until it is deleted too.

## Each package is judged only on its own tree

Under Bun's isolated linker a `workspace:*` dependency resolves through a
symlink into a sibling package's source directory. Left alone, dependency-cruiser
follows that symlink and reports the sibling's cycles against the package that
imported it — so a small frontend would fail on a large backend's tangle, which
it neither caused nor can fix. Each cruise is therefore scoped to its own source
root. A package's dependencies are checked by their own packages' gates.

Some packages have no single source root: The Storm keeps its tools, scripts and
test harness side by side, and they import one another. Checking each directory
alone would miss a cycle that leaves one and returns through another, so
`sourceRoots` cruises them as one graph. Layer paths then start at the package
root. A path relative to "the" source root would have several possible meanings,
and a rule that guessed wrong would match nothing and pass. For the same reason
every listed root has to contain modules, so a renamed directory fails the check
instead of leaving it.

## Opting in is not optional

A gate that each package chooses to join protects only the packages that
already cared. The cycles it exists to catch accumulate in exactly the others:
Delivery carried a 61-module cycle closed by `import type` edges, which
oxlint's `import/no-cycle` ignores by default, for as long as it was not opted
in.

So `compliance-check` treats every workspace with a `tsconfig.json` as a
TypeScript workspace and requires it to run `check-architecture`: an
`architecture.config.ts` that calls `defineArchitecture`, a `workspace:*`
dependency on `@shepherdjerred/architecture`, and a `lint` script that runs the
check, directly or through `bun run`. `scripts/checks/compliance/architecture-opt-in.ts`
holds the rule.

The workspaces that were not opted in when the requirement landed are listed in
`scripts/checks/compliance/architecture-allowlist.json`, each with a reason:
most have import cycles to break first, and the other two are the harness itself
and the lint preset it depends on. The list only shrinks, by the same two rules
as the console-stack allowlist plus one more. A workspace that now runs the
check must leave the list, and so must one that was removed or is no longer
TypeScript. An entry that the change base's copy of the list did not have fails
too, so a new workspace cannot join the list, and neither can one that drops the
check from its `lint`. That last comparison reads git history, which is why
`compliance-check` is not cached.

## Size limits ratchet below the hard caps

Boundaries keep modules apart; size limits keep each module readable. The shared
oxlint preset fails at hard caps (cyclomatic complexity 20, nesting depth 4, 500
counted lines per file, 400 per function), and those caps stay errors. A second
pass, `bun run cap-ratchet` (`scripts/tools/cap-ratchet.ts`), applies tighter
targets: complexity 15, nesting depth 3, 400 lines per file and 200 per
function, counted the way oxlint counts them. Test files keep the preset's own
test caps and are not measured.

Lowering the hard caps directly would mean fixing thousands of offenders first,
so the tighter targets hold through a committed baseline,
`.cap-baseline.json`. Every offender is recorded with its measured value: a
function as `<file>#<function>`, a long or deeply nested file as `<file>`. New
code must meet the targets, and an offender already on the list may not grow.

An entry that improves or disappears also fails the check, until
`bun run cap-ratchet --update` writes the smaller numbers. That keeps the
baseline exact, so slack freed in one place cannot be used up quietly later.
`--update` refuses to write if anything got worse. It judges each file and rule
on its values with function names ignored, so a rename or a refactor that
creates no new or larger offender goes through. Moving an oversized function to
another file, or any other deliberate increase, needs
`--update --allow-increase`, and the increase shows up in the baseline diff for
review.

The check judges only the files a change touches: those that differ between
the working tree and its merge base with `CI_CHANGED_BASE` (the base Woodpecker
computes for the pull request) or, locally, `origin/main`, plus any file whose
baseline entries the change edits. Everything above holds for those files, and
`--update` rewrites only their entries. Entries for other files are not judged,
because a check that judged the whole tree would fail one change for another's
drift: main moves several commits during a single CI run, every unrelated growth
or fix there would fail every open pull request, and refreshing the baseline
would never catch up. Every edit to a file passes through a change that touches
it, so the scoped check holds the same line. A base that cannot be resolved
fails the check rather than passing as a change that touches nothing.

`bun run cap-ratchet --all` judges the whole tree, for an audit or after a change
that alters what the probe measures (an oxlint upgrade or a new ignore pattern).
Tightening a target is one change: edit `CAP_TARGETS`, regenerate the baseline
with `--update --all --allow-increase`, and review the result.

The comparison and update logic lives in `scripts/tools/value-ratchet.ts`, with
its driver in `ratchet-run.ts` and the change detection in `change-scope.ts`, so
that later ratchets with the same `rule -> key -> value` shape share it.

## Each large workspace has a size and shape budget

The limits above hold one file or one edge at a time. A package can pass all of
them and still double in a month, or have every module end up depending on every
other. `bun run check-system-budgets` (`scripts/checks/system-budgets/`) holds
the whole package: every workspace over 3,000 source lines has a row in
`config/system-budgets.json` with eight measured numbers.

| Number            | What it counts                                                                                 |
| ----------------- | ---------------------------------------------------------------------------------------------- |
| `sourceLines`     | Physical lines of tracked TypeScript and JavaScript under the source root                      |
| `modules`         | Those files; tests, `.d.ts` files, `generated/` directories and nested workspaces are left out |
| `transitivePairs` | Pairs of modules where the first reaches the second through imports                            |
| `edgesPerModule`  | Imports between those modules, of every kind, per module                                       |
| `exports`         | Names exported by those modules; `export *` counts as one                                      |
| `entryPoints`     | Keys in the package's `exports`                                                                |
| `versionedIds`    | Distinct identifiers such as `parseV2`, a second version kept beside the first                 |
| `workspaceDeps`   | Distinct `workspace:` dependencies                                                             |

The modules and imports come from the same dependency-cruiser setup as the
boundary rules, so the source roots are the ones in `architecture.config.ts`,
and several `sourceRoots` are measured as one graph. A workspace with no
TypeScript there, no `tsconfig.json`, or another language, is not measured.
`--json` prints every measurement and names the workspaces it cannot measure.

A row is `growing` or `frozen`, and the mode sets how far a number may move from
its baseline. The table is a constant in the check, because a field in the data
file would let a change grant itself slack.

| Number                                      | `growing`                            | `frozen` |
| ------------------------------------------- | ------------------------------------ | -------- |
| `sourceLines`, `modules`, `transitivePairs` | 10%, or 1,000, 10 and 100 if greater | 1%       |
| `exports`                                   | 5%, or 10 if greater                 | 1%       |
| `edgesPerModule`                            | 0.10                                 | 0.02     |
| `entryPoints`, `workspaceDeps`              | 1                                    | 0        |
| `versionedIds`                              | 2                                    | 0        |

A number above its ceiling fails. So does one below its floor: the baseline is
stale, and the slack would be spent later. The packages whose growth is under
review start `frozen`; the rest are `growing`.

Growth is allowed, but it is written down. The change that needs it runs
`bun run check-system-budgets -- --write packages/<name>` and sets `reason` on
that row, in at least 20 characters. A new row, a raised number or a row moved
from `frozen` to `growing` fails without a reason that differs from the one at
the merge base. A baseline the change wrote must equal the measured values, so a
raise cannot be padded and numbers are never edited by hand. Rows the change did
not write are held only to their headroom. New files count once Git tracks them.

Several changes tested together can break a budget that each kept alone. The
headroom absorbs most of that. When it does not, the Merge Train fails with the
number and the workspace, and the later change records the growth after a
restack.

The exact rule is enforced locally: by `bun run check-system-budgets`, and by the
pre-commit hook when `config/system-budgets.json` is staged. A ready pull request
normally gets its full checks in a train, and there, on `main` and in a pull
request stacked on another branch, only the headroom applies. One change may have
written a row that another then moved within headroom, which looks the same as
padding. So a commit made with `--no-verify` can pad a raise, by at most one
headroom, because a baseline further from the measured value fails its floor.
Every other rule, including the reason for a raise, holds in the train.

## A very large change says why it is one change

Budgets bound a package, not the change that grows it. Over the 90 days before
this rule, the median commit on `main` added 70 source lines and one in twenty
added more than 3,000. The largest added over 200,000. A change that size is
hard to review, and pull requests skip the extended and browser tiers, so the
author states what ran and why the rest did not.

There is no hard cap, because some changes really are one piece. Instead,
`bun run check-large-change` (`scripts/checks/large-change/`) fails a change
that adds more than 3,000 source lines or creates more than one workspace,
unless the change adds a file such as `config/large-changes/saved-views.json`:

```json
{
  "version": 1,
  "whyNotSplit": "What couples the parts, and which split was considered and rejected (at least 100 characters).",
  "addedSourceLines": 4200,
  "createdWorkspaces": [],
  "checks": {
    "bun run verify": { "result": "passed, 128 tasks" },
    "bun run verify:extended": {
      "notRun": "The extended tier runs nightly on main."
    },
    "bun run e2e:affected": {
      "notRun": "The change is server-only, so it selects no browser suite."
    }
  }
}
```

Each check has a `result` (at least 10 characters), or a `notRun` reason (at
least 20). "Runs nightly", said in that many characters, is a fine reason: the
declaration does not ask anyone to run the heavy suites. `bun run verify`
includes this check, so expect that one failure until the file is committed. The
check cannot prove that a command ran. It makes the author state it, and the
reviewer reads it.

Lines are the added lines of `git diff --numstat -M` in hand-written TypeScript,
JavaScript, Astro, Go, Python, Rust, Swift, C#, Java and Kotlin. Moved files
count only their edits. Tests, fixtures, generated and vendored
code, lockfiles, data and every other language do not count.
`bun run check-large-change -- --json` prints the numbers and the files behind
them. It reads commits, so commit first.

A declaration covers one change. Only a file that the change itself adds counts,
so one already on `main` covers nothing, edited or not. `addedSourceLines` must
be within 10% of the measured number, or within 100 lines if that is more, and
`createdWorkspaces` must be exact. The reason may not repeat that of a
declaration already there. A change that adds a declaration deletes the ones it
started from; Git keeps them.

### Where the rule holds

Every change is measured on its own.

| Run                          | Compared with                                                    |
| ---------------------------- | ---------------------------------------------------------------- |
| Merge Train                  | Each member's merge, onto `main` and the members before it       |
| Pull request with full CI    | Its target branch, which for a stacked one is the branch below   |
| Local                        | `CI_CHANGED_BASE`, else the git-spice parent, else `origin/main` |
| Push to `main`, manual, cron | Not judged: the commits have landed                              |

The Merge Train is what enforces it, because a ready pull request normally gets
its full checks only there. A train is one commit that combines its members, so
its own diff would add up unrelated changes. Its message lists each member's
head commit in a `Member-PR` line. The check fetches those heads, merges them
again in the same order as Hub, and judges what each merge added. A failure
names the pull request.

Hub does not restack a member first. One whose stack parent has already landed
still carries the parent's commits, and its merge adds nothing for them, so
neither the parent's lines nor its declaration count against it. If a head
cannot be fetched or merged, or the merges do not end in the tree the train
tested, the check fails, because the sizes would be wrong.

So a ready pull request shows nothing until it is in a train; `bun run verify`
shows it earlier. An administrator who merges without a train skips the rule,
and a push to `main` does not catch it afterwards, because failing `main` would
block everyone for a change that has already landed.

`config/AGENTS.md` tells the automated reviewer what to ask about a declaration,
a raised budget or a new entry in the single-owner list.

## Rules with many findings are counted, not warned about

A new lint rule usually arrives with more existing findings than one change can
fix. Making it a warning does not work in this repository: about half the
workspaces lint with `--max-warnings=0`, where a warning is a ban, and the rest
ignore warnings, where it gates nothing. `custom-rules/no-use-effect` showed both
failures at once. As a warning it was silent at almost every one of its 235 call
sites, because the packages that held them had switched it off, and it was a ban
in the four React packages that fail on warnings. Those four had no effects, and
instead wrote state and refs during render, which is worse than the effects it
replaced.

Such a rule goes on probation instead. A probation rule is never in the shared
preset. The lint ratchet, `bun run lint-ratchet`
(`scripts/tools/lint-ratchet.ts`), runs a second oxlint pass from the repository
root with a config of its own that enables only the probation rules, over the
same files and ignore list as the cap ratchet, and records each rule's count per
file in `.lint-ratchet-baseline.json` (`rule -> file -> count`). It shares the
cap ratchet's comparison and update rules: a new file or a higher count fails, a
lower count fails until `bun run lint-ratchet --update` records it, and an
increase is written only with `--allow-increase=<rule>`, so it is one reviewed
line in the baseline diff. The finding is allowed, but never silent, and its
count can only fall. A change to the rules' source, or to the oxlint version, is
judged against the whole tree, since it can move counts in files it does not
touch.

The pass asserts that oxlint loaded as many rules as it configured. A rule whose
plugin is not enabled loads as nothing and reports no findings, which would
otherwise read as success. When a rule's count reaches zero, one change moves it
into the preset as an error and off the probation list.

Effects were the first rule on probation. The render-purity rules joined them,
because taking effects away is what pushed state and refs into render.
`react/refs`, a ref read or written during render, is in no preset yet.
`react/immutability`, `react/purity` and `react/set-state-in-effect` are preset
errors, but the preset's React rules apply only to `.tsx` files in workspaces
that set `react: true`, and most hooks live in `.ts` files. The ratchet counts
all four in both.

`jsx-a11y/no-autofocus` and `jsx-a11y/media-has-caption` are counted because
some findings are intended: focus moved into an opened dialog or search box, and
uploaded or recorded media that has no caption track. The ratchet does not read
`.astro`, so the preset still errors on both there.

No preset rule is set to `warn`; a test in `packages/oxlint-config` fails if one
is.

`custom-rules/no-render-phase-updates` covers what the native rules leave out.
The preset's `react/set-state-in-render` reports only unconditional updates,
which loop forever and so never survive a first run; the updates that do survive
sit behind a condition. The custom rule counts those, and any timer or microtask
scheduled during render. It also counts the guarded form React documents, a
previous value kept in state and compared on each render: that form is allowed,
but a `key` or a derived value is usually simpler, so each new one is a reviewed
line in the baseline.

## Suppressions may not grow, in any language

A gate is only as strong as its off switch. Every linter, formatter and test
runner the repository uses can be silenced from inside a file: an
`eslint-disable` or `@ts-expect-error` comment, Rust `#[allow]` and `#[expect]`,
Java `@SuppressWarnings`, Python `# noqa`, Go `//nolint`, a hadolint or
shellcheck pragma, a kube-linter annotation, a secret scanner's allow
comment, a skipped or focused test. Each of these is a check that no longer runs on that line, so
`bun run quality-ratchet` (`scripts/tools/quality-ratchet.ts`) counts them all,
per file, against `.quality-baseline.json`.

The count is per file so that it cannot be traded: removing a suppression in
one file does not buy one somewhere else. A match in a file the baseline does
not list, or more matches than it allows, fails. A file with fewer fails too,
until its entry is tightened, so freed slack is not used up later. Most
entries are zero; the ones that are not record what was already there when the
rule arrived, and they may only fall.

The search covers every tracked file under `packages/`, `scripts/`, `ci/`,
`typings/`, `config/`, `.github/` and the repository root, as `git ls-files`
lists them. It deliberately does not skip directories by name, because
hand-written code lives under names such as `dist/` and `archive/`; only
generated code and the vendored `discord-video-stream` fork are left out, by
path. Each rule lists its patterns per language (`quality-ratchet-rules.ts`),
and a file's language comes from its name or, for an extensionless script,
its shebang (`quality-ratchet-files.ts`). Patterns are matched where the
mechanism is live, not in prose: a runbook that quotes `|| true` is not shell.

`bun run check-suppressions` applies the same rules and baseline. As a
pre-commit hook it judges only the staged files, so the feedback is immediate;
in CI it judges the whole tree, so a commit made with `--no-verify` still
fails. A deliberate exception is a per-file baseline entry, reviewed in the
pull request, never a skipped hook. Each rule's test seeds one violation per
language and proves it is counted.

## Relaxing the shared lint preset needs a reason

Most suppression does not happen in a file comment. It happens in a package's
`oxlint.config.ts`, which can switch a preset rule off for a glob, lower it to
a warning, raise a cap such as `max-lines`, drop a rule through a preset
option, or ignore a path outright. `bun run check-config-suppressions`
(`scripts/checks/config-suppressions/`) imports every tracked config, compares
it with the `recommended()` variant it was built from, and writes each
relaxation as one entry, such as `off no-console @ scripts/**/*.ts` or
`ignore examples/**`. Importing the config, not parsing its text, sees through
constants and helpers. The preset's own relaxations (its `warn` rules, the
rules its override blocks switch off, and its default ignores) are entries
too, under `packages/oxlint-config/src/index.ts`. An override's `excludeFiles`
is an entry as well (`exclude-files <glob> @ <files>`): the files it leaves out
lose the override's rules.

Every other linter and formatter is relaxed in its own config file, and the
same snapshot reads those too. Each tracked config is parsed with its real
parser (YAML, TOML, JSONC, XML, or the TypeScript AST for the two checks that
keep their list in code), and its entries are keyed by the file's path: the
hadolint, kube-linter, golangci-lint, SwiftLint and PHPStan configs (with every
`allow*` exception under a PHPStan `disallowed*` rule) and SwiftLint baselines; `.editorconfig` analyzer severities lowered below `warning`, and
MSBuild `NoWarn` or analyzers switched off; PMD excludes and suppress
properties; Cargo lints set to `allow`; ruff and pyright excludes, ignored
rules and quieted reports; markdownlint, oxfmt, jscpd and knip ignores, and the
import patterns and comments jscpd skips; the
gitleaks allowlist; `.trivyignore` and `.shellcheckrc`; flags that loosen a
linter in a package's lint scripts or a `scripts/tools` wrapper (such as
`--disable-nested-config` or `--severity=warning`); and the compliance check's
exemptions. The language-coverage exemptions state their reasons in their own
file, so their entries carry the reference `stated in the config` rather than
a copy, and the check fails if the file stops stating one.

Each entry is recorded under `config-suppressions` in `.quality-baseline.json`
with a one-line reason, and the comparison is exact in both directions. A new
relaxation fails until it is recorded with a reason; a relaxation that is gone
fails until its entry is deleted, so the list never describes a config that
no longer exists. A tightening, such as a higher severity or an extra banned
import, is not an entry, but any change to a rule's options is, because its
direction cannot be read from the options alone.

The entries that existed when the check arrived carry the reason
`legacy: unreviewed`. The check prints how many do, counted from the entries.
The total is not stored: two changes that each remove an entry would each store
a total that is wrong once a Merge Train combines them.

That number can only fall, because the check compares each legacy entry with
the merge base (`CI_CHANGED_BASE` in CI, which in a Merge Train is the main
commit the train is built on, else `origin/main`, as the cap ratchet does). A
legacy entry must have been legacy there. The one exception is a config that a
change to the check starts to snapshot: its entries may be legacy if the base's
copy of the config already had them. A moved config, a reviewed entry and a new
entry in a config that is already recorded all need a real reason, and a base
that cannot be resolved fails the check. When the merge base is `HEAD` itself,
as on `main`, `HEAD` is also compared with its parent.

`--update` rewrites the section to match the configs: it keeps reasons, drops
vanished entries, and gives a new entry the reason `TODO: reason`, which still
fails.

oxlint replaces a rule's options wholesale, so a config that adds its own
`no-restricted-imports` paths spreads the preset's `restrictedNodeImportPaths`
into them; otherwise the preset's Node built-in ban silently disappears for
those files.

## Source files may not grow past 500 lines

The same ratchet holds a length limit for every language that oxlint does not
cover. A tracked source file of more than 500 physical lines must be listed
under `file-length` in `.quality-baseline.json` with its line count, and the
count may only fall. A new file over the limit, or a listed file that grew,
fails. A listed file that shrank, or dropped to 500 or fewer, fails too until
its entry is lowered or removed, so the headroom is not spent later;
`bun scripts/tools/quality-ratchet.ts --tighten-file-length` does that, and can
only lower or drop entries, never add or raise one.

Lines are physical: the file's newlines, plus one when the last line has no
terminator. They are counted from bytes, so they do not depend on encoding or
on how a language's linter treats comments. That is why TypeScript is left out:
oxlint's `max-lines` skips comments and allows tests 1,500 lines, and the cap
ratchet already holds that count, so a second rule that disagreed with it would
freeze legal test files. The rule reads Java and Kotlin, Rust, Go, C#, Python,
Swift, CSS, JavaScript, Astro, XAML, PHP, shell, PowerShell, Lua and
Dockerfiles. It does not read data and prose: SQL migrations (immutable and
checksummed), HTML, Markdown, JSON, YAML, TOML and HCL. Generated code (a
`generated/` directory in any case, or a `.generated.` file name) and the
vendored `discord-video-stream` fork are left out, and so is anything not
tracked: build output never counts, while hand-written code under `dist/` does.

The task's Turbo `inputs` list every one of those extensions, so a cached pass
cannot hide a Java file that grew.

## Duplicated code may only shrink, in any language

`bun run jscpd` (`scripts/tools/jscpd/`) finds exact copies of 70 tokens or
more and holds each language to its own committed baseline: TypeScript to
`.jscpd-baseline.json`, and every other language to
`.jscpd-baseline.<language>.json`. One repository-wide percentage would let new
copies in one package hide behind deletions in another. A baseline instead lists
each pair of files that share code, with the number of clones and their tokens.
Line numbers are not part of it, so moving code inside a file changes nothing.

The comparison is exact in both directions. A new pair, another clone in a
known pair, or a larger clone fails. So does an entry whose clone is gone or
smaller, until `bun run jscpd --update` lowers it. An update that would add
duplication writes nothing: it needs `--allow-new-clones=<language>`, which is
for deliberate, reviewed copies. A language whose scan reads no files fails
too, because an empty scan would otherwise pass forever.

`.jscpd.json` configures TypeScript and `.jscpd-languages.json` the rest: Java,
Kotlin, Go, Rust, Swift, C#, Python, PHP, CSS, JavaScript, Astro, shell,
PowerShell and Lua. SQL migrations are left out because they are immutable, so
their copies could never shrink. Files with no extension are not read. Three
choices there are easy to get wrong:

- File-header statements are ignored, by a pattern for each style: imports and
  package statements, and PHP's `declare`, `namespace` and `use`, Rust's `use`,
  and C#'s `using` directives. The patterns match only at the start of a line, so
  a closure's `use (...)`, a trait's `use` and C#'s `using var` still count. A single
  pattern that runs from `import` to the next `;` works for Java, but Go and
  Swift have almost no semicolons, so it swallows the code after the imports and
  hid half of Go's clones.
- Comments are skipped for Java only, because its Javadoc pads short matches past
  70 tokens.
- Ignored paths are exact and each has a reason in `.quality-baseline.json`.
  There is no `dist` or `archive` glob, because hand-written Java and Rust live
  in directories with those names. Build output is untracked and jscpd reads
  `.gitignore`.

The languages are scanned in parallel, and those with the same settings share a
scan, because the check runs before every commit and walking the tree is most
of its cost.

## PHP findings may only fall

PHPStan checks the forum's PHP at its strictest level. The findings that existed
when it arrived are in its own baseline, `phpstan-baseline.neon`. PHPStan fails
when an entry there no longer matches, but it lets anyone regenerate the file
with more. So the ratchet also reads that file, and
holds each PHP file's total under `phpstan-baseline` in `.quality-baseline.json`
on the same terms as a file's length.
`bun scripts/tools/quality-ratchet.ts --tighten-phpstan-baseline` lowers the
totals after a fix.

XenForo's source is proprietary, so PHPStan reads declarations of it that we
wrote by hand from our own calls. They check that our code agrees with itself.
They cannot check that XenForo agrees with us; only a run against a licensed copy
does that.

## Coverage may not fall

Test coverage is enforced on the same terms: as a gate that can fail, scoped
to the package's own code. A fixed percentage chosen once does neither job
well. Set above where a package is, it fails every night and stops carrying
information; set below, it is met and forgotten. So the gate is a ratchet: a
workspace's coverage may not fall more than half a point below the figure it
last reached, a tolerance for nondeterministic paths, and the committed
baseline in `.coverage-baseline.json` only moves up unless someone writes down
why it should go down.

The figure is the merged report of every `ci` tier step of the workspace,
because a shard or group sees only part of the suite. Scout's fixed 70% was
evaluated per shard, failed every night, and said nothing about the suite. Like
the import rules, the figure covers only the workspace's own files: a nested
workspace's sources count toward that workspace, not toward its parent.

A ratchet that lists only some workspaces protects only those, and nobody notices
the rest. So every workspace with tests has a figure or an exemption with a
reason, and a pull request that adds a workspace with neither fails. That check
reads files and runs no test. Coverage itself is measured once a night, because
instrumenting every suite on every pull request would cost more than it finds.

The price is that a drop appears after the merge. Often it is right: deleting
well-tested code lowers the percentage of what is left. The nightly's issue names
the workspace, and the way to accept the drop is to write its reason next to the
lower figure, where the reviewer of that change sees both.

Rust, Gradle, Swift and Python tests and plain command steps have no collector.
They are recorded with their reasons rather than left out, so what the figures do
not cover is written down. The file's keys and the commands are in the
[CI test tiers reference](/reference/ci-test-tiers/#coverage-baseline).

## Every file has an owner

The gates above only judge the files their tools read, and a file no tool reads
fails nothing. A TypeScript file left out of a workspace's lint path list, a Go
module Turbo cannot see, or a new language nobody wired up is silently
ungated. `bun run check-language-coverage`
(`scripts/checks/language-coverage/`) makes those holes a committed list.

The universe is `git ls-files` outside `sandbox/`, never a directory pattern:
`packages/the-storm/plugin/dist/` is a hand-written Gradle module, and a rule
that skipped every `dist/` would hide it. Each file gets a type from its
extension, its name (`Dockerfile`, a chezmoi `dot_bashrc`) or, when it has no
extension, its shebang. That rule lives in `quality-ratchet-files.ts`, so the
quality ratchet and this check never disagree about what a file is; the
ratchet folds the types into the comment syntax its patterns read. For each
aspect, format and lint, the check works out
which tools CI actually runs on it. It reads that from the same places the
tools do: the root `format:check`, `markdownlint`, `shellcheck`, `shfmt`,
`hadolint`, `ruff`, `pyright`, `check-prisma-schemas`, `golangci-fmt` and
`swift-format` scripts with their ignore lists
(`.oxfmtrc.json`, `.markdownlint-cli2.jsonc`, `ruff.toml`,
`pyrightconfig.json`); the `paths` in a `phpstan.neon`; each workspace's
scripts that CI reaches from `VERIFY_TASKS`, its own `turbo.json` and the
Woodpecker lanes; and, for oxlint, the paths each `oxlint-run` names minus the
ignore list of the config that applies. Nothing is declared twice, so a
narrowed lint script or a new ignore pattern shows up as a hole.

A file aspect with no tool needs an entry in
`scripts/checks/language-coverage/exemptions.json`. `exemptions` are permanent
and say why no tool should read the files: images, fonts, lock files,
generated data, vendored code, JSON validated by its owning package,
checksummed SQL migrations. `gaps` are the holes that a later change will
close, one entry per file type and aspect, each naming the slice that closes
it. The check runs in report mode: today's holes are all listed, and it prints
a table of every file type with the tools that reach it.

A gap is counted only where a contributor can act on it. When a tool exists
for the type and aspect but does not reach some files, as with TypeScript
outside a workspace's oxlint path, the entry counts files per workspace and
only shrinks: a new file in the hole fails, and so does a count that falls
until `--shrink` lowers it. When no tool exists anywhere for the pair, as for
SQL lint or YAML lint, the entry carries no counts and the report prints
its total: every new migration or YAML file would otherwise fail CI with
nothing the author could fix. The check reads which pairs have a tool from its
own tool table, not from a hand-written list. Once a slice adds the tool,
`--shrink` records that day's counts and the pair is counted from then on.

Some failures do not depend on a tool existing. A file with no type and no
exemption fails, and so does a type and aspect with no entry. An entry with
no hole left fails, as does an exemption that matches nothing any more, and a
root tool missing from `VERIFY_TASKS`. Once `gaps` is empty, every file in the
repository is formatted and linted or carries a reason it is not.

### One lint configuration per language

Shell, Go and Rust each have a single root configuration, so a tree cannot
quietly lint to a weaker standard. `.shellcheckrc` holds shellcheck's checks
with no severity floor, and `shellcheck` selects scripts by name and shebang;
`check-shell-strict-mode` requires `set -euo pipefail` (`set -eu` under
`#!/bin/sh`) as the first statement, with the scripts that cannot run under
strict mode recorded, with a reason, in
`scripts/checks/shell/strict-mode-exemptions.json`. That file only shrinks: an
entry for a script that now passes fails the check. `.golangci.yml` configures
every Go module, `golangci-fmt` formats every tracked Go file with its
formatters, and `nolintlint` fails a `//nolint` that suppresses nothing.

The `shfmt` script checks shell formatting (`shfmt -i 2 -ci -bn`) on the
scripts `shellcheck` selects plus the shell startup files, and runs
`fish_indent --check` on fish files. Neither formatter can be switched off for
a region: passing flags stops shfmt reading `.editorconfig`, and it has no
ignore comment. Vendored agent skills and chezmoi templates are not formatted.

`swift-format` checks every tracked Swift file against the root `.swift-format`,
which names every rule on or off, so a new release cannot change one silently. A
second configuration file or a `.swift-format-ignore` fails it. The formatter
comes from the Swift image that builds SwiftLint for CI, and that version
decides: Linux must run exactly it, while a Mac runs the one in its Xcode and
says when the two differ.

Cargo
shares lint levels only inside one workspace, so each Rust lint root copies
`scripts/checks/rust/canonical-lints.toml` (plus the per-tree deltas declared
there) and `check-rust-lints` fails when a copy differs. Clippy thresholds
live in the one root `clippy.toml`, and `allow_attributes` makes `#[expect]`
with a reason the only way to suppress a Rust lint. A lint joins the shared
configuration only with zero findings in every tree; a lint with findings
arrives in the slice that fixes them.

## Related

- [Why the CI pipeline has so many steps](/explanation/ci-pipeline-shape/)
- The Scout package boundaries, in `packages/scout-for-lol/README.md` under
  "Architecture boundaries".
- `packages/architecture/README.md` in the repository, for how to opt a package
  in and declare boundaries.
