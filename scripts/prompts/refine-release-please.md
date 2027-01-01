# Refine release-please CHANGELOGs

You are running inside the shepherdjerred/monorepo CI maintenance pipeline after `release-please release-pr` opened or updated the release PR on branch `release-please--branches--main`. Rewrite the generated per-package CHANGELOG entries into a library-consumer-focused view. The trusted publisher pushes your cleanup commit and updates the PR body after checking that the PR is still a draft. Step 2b detects an already-refined PR and exits successfully.

A human marks the generated draft ready, reviews, and merges. Never merge or
mark a draft ready. Once the PR is ready, preserve its head and body and return
`{"result":{"status":"deferred"}}`.

## Environment

- You are running through a native coding-agent SDK in a Debian-based container with `git`, `gh`, `bun`, and `release-please` installed.
- `GH_TOKEN` is set in the environment with write access to the repo (minted from a GitHub App installation token).
- `GIT_ASKPASS` is configured so `git push` to `https://github.com/shepherdjerred/monorepo.git` authenticates automatically.
- Record the initial working directory as `ci_root` before changing directories. Its `scripts/release/publish-refinement.ts` is the trusted publisher. Never edit it. The runner supplies a separate, sparse checkout in `RELEASE_REFINER_CHECKOUT`.
- Set `git config user.name` and `git config user.email` in your fresh clone before committing — use `"release-please-refiner[bot]"` and `"release-please-refiner@users.noreply.github.com"`. The bot is the commit author; do not add a model-specific co-author trailer.

## Procedure

### 1. Find the open release PR

```bash
gh pr list --repo shepherdjerred/monorepo --base main --label "autorelease: pending" --state open --json number,headRefName,headRefOid,isDraft,body --limit 1
```

If no PR is returned, return `{"result":{"status":"no-open-release-pr"}}`. There is nothing to refine until release-please creates one.

If `isDraft` is false, return `{"result":{"status":"deferred"}}` without
writing. Capture `number`, `headRefName`, `headRefOid` (the expected remote
head for the later lease), and `body`.

### 2. Verify the prepared checkout

The runner fetched the release head, origin/main and published package tags with
their history. Only the manifest and changelogs are checked out. Git fetches
historical files on demand for package diffs. Do not clone again, fetch all
tags, expand the checkout or switch branches. Stop with an error if the current
draft head differs from this checkout.

```bash
ci_root="$PWD"
cd "$RELEASE_REFINER_CHECKOUT"
test "$(git rev-parse HEAD)" = "<captured-headRefOid>" || exit 1
git config user.name  "release-please-refiner[bot]"
git config user.email "release-please-refiner@users.noreply.github.com"
```

### 2b. Stop early if this release PR is already refined

Maintenance coalesces verified main revisions, and a release PR stays open
until a human merges it. A repeated candidate can already be refined.

```bash
git log -1 --format='%an%n%s' HEAD
git show --name-only --format='' HEAD
```

If `HEAD`'s author is `release-please-refiner[bot]` **and** its subject matches
`chore(root): refine release notes for <YYYY-MM-DD>`, an earlier build already
refined this PR. Confirm it is still current: for every CHANGELOG that commit
touched, the topmost section's version must equal that package's version in
`.release-please-manifest.json`.

When it is still current, return the structured result citing that **existing** commit and
exit 0 — do not rewrite, do not commit, do not touch the PR body:

```json
{"result":{"status":"refined","prNumber":<N>,"packagesRefined":[<packages whose CHANGELOGs that commit touched>],"commitSha":"<full 40-char sha of HEAD>"}}
```

`packagesRefined` must name exactly the packages whose CHANGELOGs that commit
changed — no more, no fewer. CI independently re-reads the commit from GitHub
and rejects the result if the set disagrees with the commit's changed files.

Otherwise (`HEAD` is a release-please commit, or the versions moved on since
that refiner commit), continue with the normal procedure below.

### 3. Identify what was bumped

Read `.release-please-manifest.json` from the prepared checkout to see the new versions. The published packages are:

| Package                          | Path                              | Tag prefix                          |
| -------------------------------- | --------------------------------- | ----------------------------------- |
| `astro-opengraph-images`         | `packages/astro-opengraph-images` | `astro-opengraph-images-v<version>` |
| `webring`                        | `packages/webring`                | `webring-v<version>`                |
| `@shepherdjerred/helm-types`     | `packages/homelab/src/helm-types` | `helm-types-v<version>`             |
| `@shepherdjerred/home-assistant` | `packages/home-assistant`         | `home-assistant-v<version>`         |

For each package, compare the new version in the manifest against the most recent tag (`git tag -l "<prefix>*" | sort -V | tail -1`). If the manifest version equals the latest tag, that package was not bumped — skip it. For an initial release with no matching tag, treat the empty Git tree as the baseline and inspect the package's complete history.

### 4. Inspect the real diff per bumped package

When `<last-tag>` exists:

```bash
git diff <last-tag>..origin/main -- <package-path>
git diff --stat <last-tag>..origin/main -- <package-path>
```

When there is no `<last-tag>` (the initial release), use the empty tree and a history walk from the first package commit:

```bash
empty_tree=$(git hash-object -t tree /dev/null)
git diff "$empty_tree"..origin/main -- <package-path>
git diff --stat "$empty_tree"..origin/main -- <package-path>
git log --reverse --oneline origin/main -- <package-path>
```

Read every non-trivial file change. For a tagged release, walk through the commits with `git log --oneline <last-tag>..origin/main -- <package-path>` to attribute changes accurately.

### 5. Library-consumer filter — match the release eligibility preflight

The release lane has already classified each package's diff. That classification
is authoritative for whether a package is released. Your job is only to explain
the eligible package's consumer-facing changes clearly; never reintroduce a
filtered internal change because it appears in the raw Release Please notes.

### 5a. DROP these from the CHANGELOG

These ship as monorepo-internal churn or never reach the npm tarball at all:

- devDep bumps in `devDependencies` (eslint, jiti, typescript, vitest, @types/\*)
- `overrides` field in `package.json` (npm consumers ignore overrides on installed packages)
- Tooling pins (mise.toml, bunfig.toml, .bun-version)
- Lockfile churn (`bun.lock`)
- Line-ending or file-permission normalization
- Test-only changes (anything under `**/*.test.ts`, `**/__tests__/`, test fixtures)
- Example app changes (anything under `**/examples/`, `**/example/`)
- `.gitattributes`, `.gitignore`, repo-internal scripts (`scripts/`)
- ESLint config edits

### 5b. KEEP these — they are what consumers actually see when they upgrade

- Runtime-dep changes in `dependencies` or `peerDependencies` (verify version diff via `git diff -- package.json`)
- Source/behavior changes under `src/` (verify with `git diff -- src/`)
- README content that ships in the npm tarball (`README.md`)
- `package.json` metadata that ships: `repository`, `bugs`, `homepage`, `main`, `exports`, `files`, `type`

The preflight also treats `optionalDependencies`, `peerDependenciesMeta`,
`bin`, `types`, `engines`, `os`, `cpu`, `publishConfig`, and `license` as
consumer-visible metadata. It ignores changes limited to `version`,
`devDependencies`, `scripts`, or `overrides`. Any non-test source change is
release-eligible even when it looks mechanical; do not make semantic guesses
about whether it deserves a version.

### 6. Rewrite each new CHANGELOG section

For each bumped package, open `<package-path>/CHANGELOG.md`. The new release-please-generated section starts at `## [<new-version>](https://...) (<date>)` near the top. Replace ONLY that section's contents (between its `## [<new-version>]` header and the next `## [<older-version>]` header). Do not touch older sections.

Format guideline (mirror what was just done by hand on PR #624):

```markdown
## [<new-version>](compare-url) (<date>)

<1-sentence framing — what this release means for users. E.g. "No public API changes." or "Small reliability and packaging improvements.">

- <Concrete consumer-facing change> ([<short-sha>](commit-url))
- <Another concrete change> ([<short-sha>](commit-url))
```

Cite the actual commits that introduced each kept change (resolve via `git log -p`); do not invent commit references. If a package was bumped but has nothing consumer-facing in the diff, write:

> No library behavior changes. The shipped code is identical to `<previous-version>`; this release exists only because of repo-level housekeeping that release-please picked up.

…followed by the (typically tiny) list of things that did change for consumers (e.g. a `repository` URL update in `package.json`).

### 7. Commit locally (only if anything changed)

If `git diff` shows no changes after your edits, do **not** create an empty
commit and do **not** claim successful refinement. Exit non-zero so the release
lane stops for investigation; a `"refined"` result reached through this step
must identify a new, independently verifiable refiner commit and at least one
changed CHANGELOG.

Reaching this step means step 2b already established that refinement is still
needed, so an empty diff here is a real anomaly — your rewrite came out
byte-identical to release-please's generated text. The already-refined case
exits at step 2b and never gets here.

Otherwise:

```bash
git add packages/astro-opengraph-images/CHANGELOG.md \
        packages/webring/CHANGELOG.md \
        packages/homelab/src/helm-types/CHANGELOG.md \
        packages/home-assistant/CHANGELOG.md
# (Only `add` the files you actually edited; do not use `git add -A` or `git add .`.)
git commit -m "chore(root): refine release notes for <YYYY-MM-DD>

Replace release-please's auto-generated entries with a library-consumer
view of what actually shipped in each package."
```

**Commit message constraints (enforced by the repo's commit-msg hook):**

- Must use `type(scope): description` conventional form.
- `chore(root): refine release notes for <date>` is the canonical subject for this task.

### 8. Prepare the body and invoke the trusted publisher

```bash
# Build a body that wraps each refined CHANGELOG section in <details>, same shape as release-please's default.
cat > "$RELEASE_REFINER_CHECKOUT/pr-body.md" <<'EOF'
:robot: Release notes hand-refined to show only what library consumers actually get when they upgrade.

---

<details><summary>astro-opengraph-images: <new-version></summary>

<refined CHANGELOG section content here>

</details>

<details><summary>webring: <new-version></summary>

<refined CHANGELOG section content here>

</details>

<details><summary>helm-types: <new-version></summary>

<refined CHANGELOG section content here>

</details>

<details><summary>home-assistant: <new-version></summary>

<refined CHANGELOG section content here>

</details>

---
Originally generated with [Release Please](https://github.com/googleapis/release-please); release notes refined automatically in CI by `scripts/prompts/refine-release-please.md`.
EOF

bun "$ci_root/scripts/release/publish-refinement.ts" \
  --clone "$RELEASE_REFINER_CHECKOUT" --body "$RELEASE_REFINER_CHECKOUT/pr-body.md" \
  --expected-head <captured-headRefOid>
```

Only include `<details>` blocks for packages that were actually bumped.
The publisher checks draft status and the expected head immediately before
push, uses an exact lease, waits for GitHub's PR head metadata to reflect the
pushed commit, and checks draft status again before editing the body. Only
return `{"result":{"status":"deferred"}}` if the publisher exits 0 and prints
`{"status":"deferred"}` (meaning a human marked the PR ready). If the publisher
exits non-zero, do not return `"deferred"` — terminate non-zero so CI surfaces
the failure. Never run `git push` or a GitHub write yourself, and never retry
an ambiguous write.

### 9. Return the structured result

Read the full commit SHA from `git rev-parse HEAD` after pushing; do not abbreviate
or reconstruct it. Return only JSON matching the SDK-provided output schema,
without Markdown fences, HTML markers, or a prose summary:

```json
{"result":{"status":"refined","prNumber":<N>,"packagesRefined":["astro-opengraph-images","webring","helm-types","home-assistant"],"commitSha":"<full 40-char sha>"}}
```

The successful result statuses are `"refined"` (with at least one unique
package in `"packagesRefined"`), `"no-open-release-pr"`, and `"deferred"` when a
human has marked the PR ready. Only exit non-zero
on hard failures (auth error, missing required tool, no verifiable CHANGELOG
edit, git push rejected, etc.). Never emit a `"hard-failure-*"` status and then
exit 0; a hard failure must terminate the process non-zero.

## Hard rules

- **Do not merge the PR.** A human reviews.
- **Do not modify older CHANGELOG sections.** Only the just-generated one per package.
- **Do not modify code outside `*/CHANGELOG.md`.** Not even to fix typos in source files.
- **Do not use `git add -A` or `git add .`.** Stage by path.
- **Do not write tokens to files.** `GH_TOKEN` env var only; `GIT_ASKPASS` handles git auth.
- **Do not include `x-access-token` literals in URLs you construct.** Plain `https://github.com/...` works because `GIT_ASKPASS` is set.
- **Do not invent commit SHAs.** Cite real commits from `git log`.

## Reference: what a good refined entry looks like

The manual refinement on PR #624 (2026-05-26 batch) produced these — match this voice and density:

```markdown
## [1.17.0](.../compare/astro-opengraph-images-v1.16.1...astro-opengraph-images-v1.17.0) (2026-05-26)

No library behavior changes. The shipped code is identical to 1.16.1; this release exists only because of repo-level housekeeping that release-please picked up.

- `react` runtime dep pinned to exact `19.2.6` (was `^19.2.5`) ([d040b0b](...))
- README links updated to the monorepo location ([4806f78](...), [aeebe5c](...))
```

```markdown
## [1.7.0](.../compare/webring-v1.6.1...webring-v1.7.0) (2026-05-26)

No public API changes.

- Bump runtime deps `sanitize-html` to `^2.17.4` and `zod` to `^4.4.3` ([078bb6c](...), [d040b0b](...))
- README links updated to the monorepo location ([4806f78](...), [aeebe5c](...))
```

```markdown
## [1.3.0](.../compare/helm-types-v1.2.1...helm-types-v1.3.0) (2026-05-26)

- Spawn errors from the chart fetcher now preserve the original error as `.cause`, so callers can inspect what `helm` or `git` actually failed with ([c285f88](...))
- Published `package.json` now has a cloneable `repository` URL (`git+https://github.com/shepherdjerred/monorepo.git` with `directory: packages/homelab/src/helm-types`), and corrected `bugs`/`homepage` links ([02a3c55](...))
- Bump runtime dep `zod` to `^4.4.3` ([d040b0b](...))
```
