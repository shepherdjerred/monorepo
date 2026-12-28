---
title: Track a version pin with Renovate
description: Track a hand-written version pin in Hub, group it with matching pins, and refresh companion values when applying an upgrade.
sidebar:
  order: 10
---

A version pin outside a package manifest is tracked by a hint comment directly
above it. One custom manager in [`renovate.json`](https://github.com/shepherdjerred/monorepo/blob/main/renovate.json), "Hinted
version pins", reads every hint. A check fails the build when a hint is not
read.

The daily CLI scan publishes available updates and lookup warnings to Hub.
Keep exclusions in `renovate.json`. Scope the rule to the dependency or
version range and record the reason in the rule description.

## 1. Check that the pin needs a hint

| The pin is                                                                                | Do this                                                               |
| ----------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| A tool in [`.mise.toml`](https://github.com/shepherdjerred/monorepo/blob/main/.mise.toml) | Nothing. Renovate's mise manager tracks it without a hint.            |
| A `FROM` image in a Dockerfile                                                            | Nothing. Renovate's Dockerfile manager tracks the tag and digest.     |
| An image, chart or integration the cluster runs                                           | Add it to the [version catalog](packages/version-catalog/README.md).  |
| An OpenTofu provider                                                                      | Follow [Change an OpenTofu stack](/how-to/change-an-opentofu-stack/). |
| An `ARG`, `ENV`, shell variable or constant in a script                                   | Continue with step 2.                                                 |

Only `dotnet` and `java` carry hints in `.mise.toml`. The mise manager cannot
resolve either one.

## 2. Write the hint

Put the hint on the line directly above the pin. A blank line or another
comment between them hides the pin.

```dockerfile
# renovate: datasource=github-releases depName=cli/cli
ARG GH_CLI_VERSION=2.96.0
```

| Field            | Required | Meaning                                                                      |
| ---------------- | -------- | ---------------------------------------------------------------------------- |
| `datasource`     | yes      | A [Renovate datasource](https://docs.renovatebot.com/modules/datasource/) id |
| `depName`        | yes      | The package in that datasource, such as `owner/repo`                         |
| `packageName`    | no       | The lookup name when it differs from `depName`                               |
| `registryUrl`    | no       | A registry other than the datasource's default                               |
| `versioning`     | no       | A [versioning scheme](https://docs.renovatebot.com/modules/versioning/)      |
| `extractVersion` | no       | A regular expression whose `version` group turns a tag into the version      |

Fields appear in the order of the table. The pin line is one of these forms.

| Form                           | Example                                     |
| ------------------------------ | ------------------------------------------- |
| `ARG` or `ENV` in a Dockerfile | `ARG UV_VERSION=0.13.0`                     |
| A shell variable               | `MISE_BOOTSTRAP_VERSION="v2026.10.6"`       |
| A Python assignment            | `NERD_FONTS_VERSION = "v3.5.0"`             |
| A TypeScript constant          | `export const PYRIGHT_VERSION = "1.1.414";` |
| A Windows batch variable       | `set "CF_VERSION=0.15.0"`                   |

In a batch file, write the hint as a `rem` comment.

Keep the value in the form upstream tags it. A pin without a leading `v`
stays without one after an update, and a pin with one keeps it.

### Pin a tag together with its commit

Use `github-tags` and put an `ARG` whose name ends in `_COMMIT` on the next
line. Renovate moves the version and the commit in one update.

```dockerfile
# renovate: datasource=github-tags depName=Kometa-Team/Kometa extractVersion=^v(?<version>\d+\.\d+\.\d+)$
ARG KOMETA_VERSION=2.5.1
ARG KOMETA_COMMIT=1b43f5f113242059c74330bebed041d5f94f50c7
```

### Follow a branch head

Use `git-refs` with the repository URL and a ref. `ref=HEAD` follows the
default branch even when upstream renames it.

```dockerfile
# renovate: datasource=git-refs depName=cctools-port packageName=https://github.com/tpoechtrager/cctools-port ref=HEAD
ARG CCTOOLS_COMMIT=904de2a71d4da6a9b30d2efaf912a10ddc7d9ddb
```

:::caution
Renovate rewrites every occurrence of the pinned value inside the hint and the
pin line. Do not repeat the value in the hint.
:::

## 3. Cover the file

Dockerfiles and TypeScript files under a `scripts/` directory are covered
already. For any other file, add its path to the `managerFilePatterns` of the
"Hinted version pins" manager in [`renovate.json`](https://github.com/shepherdjerred/monorepo/blob/main/renovate.json).

## 4. Group pins that must be equal

When a check or a build requires two pins to match, add a `packageRules` entry
with a `groupName` that matches both. Hub then tracks them as one candidate for
the dependency updater.
Match on `matchPackageNames`: the mise manager reports a tool under its
upstream package name, so one rule covers the `.mise.toml` pin and the hinted
copy.

When a checksum sits beside the pin, add a `prBodyNotes` line to the rule that
names the checksum. Renovate cannot compute it.

## 5. Verify

1. Run the hint check:

   ```bash
   bun run renovate-hints
   ```

2. Add the pin to the `HINTED_PINS` table in
   [`scripts/renovate-config.test.ts`](https://github.com/shepherdjerred/monorepo/blob/main/scripts/renovate-config.test.ts) and run
   the tests:

   ```bash
   bunx turbo run test --filter=@shepherdjerred/root-scripts
   ```

3. Confirm Renovate extracts the pin. With configured Renovate secrets, run:

   ```bash
   bun run renovate-dry-run extract
   ```

   Without those secrets, run `bun run renovate-dry-run extract --isolated-checkout`
   in a disposable checkout. That option temporarily rewrites its Renovate
   configuration to remove unavailable secret-backed host rules.

   The report is written to `$TMPDIR/renovate-extract.json` (pass
   `--report-path <path>` to override). The pin appears under
   `packageFiles.regex` for its file. To also check upstream registry lookups,
   run `bun run renovate-dry-run lookup`.

:::caution
Always use `bun run renovate-dry-run [extract|lookup]` (`scripts/tools/renovate-dry-run.ts`)
instead of invoking `renovate` directly with a placeholder
`DOCKERHUB_RENOVATE_TOKEN`. The `docker.io` host rule names the real account,
so a lookup with a placeholder token locks Docker Hub and breaks `main` builds.
The wrapper rejects placeholder tokens and strips `hostRules` entries for
unprovided secrets.
:::

## Track a Minecraft plugin from Modrinth

A Modrinth plugin pin is its download URL, with no hint. The
`custom.modrinth` datasource in [`renovate.json`](renovate.json) treats the
whole file URL as the version and orders builds by the version in the file
name.

1. Pin the build's primary file URL. Its file name must carry the version,
   such as `Chunky-Bukkit-1.5.66.jar`. Renovate offers only `release` builds
   with the same name prefix, so a Fabric or Velocity build never replaces a
   Bukkit one.
2. Put the URL where a Modrinth manager reads it. Each manager asks Modrinth
   for builds of one Minecraft version only.
   - The Storm: [`server/plugins.json`](packages/the-storm/server/plugins.json)
     and its copies in the e2e harness, [`mc-harness`](packages/mc-harness/src/pins.ts)
     and the Gradle `runServer` task. It asks for the Paper family in
     `server/plugins.json`.

3. When a server moves to a new Minecraft version, change `game_versions` in
   that manager's `registryUrlTemplate`. The root script tests fail until it
   matches.
4. A URL Renovate must not follow, such as a `latest` link or a file name
   without a version, goes in `UNTRACKED_MINECRAFT_URLS` in
   `scripts/renovate-mirrored-pins.test.ts` with its reason.

## Finish a half upgrade

An upgrade can require a companion checksum, lockfile, or generated file. When
applying an upgrade manually, refresh those files on the same branch as the pin.

1. Check out the branch with the proposed pin change.
2. Refresh the companion the package rule names, from the checksum file
   upstream publishes for that release.
3. For a `.mise.toml` change, relock and record the release date:

   ```bash
   mise lock --platform linux-x64,macos-arm64
   bun run check-tool-pin-age --update
   ```

   The second command fails if the release is under 30 days old. For a targeted
   update, see [Take a release under 30 days old](#take-a-release-under-30-days-old).

4. Run the sync checks, then push:

   ```bash
   bun run toolchain-version-sync
   bun run mise-lock-sync
   bun run check-tool-pin-age
   ```

### A Storm plugin

Renovate moves only the plugin's `url`, in every file that copies it. Modrinth
publishes no SHA-256, so the rest is manual.

1. In [`server/plugins.json`](packages/the-storm/server/plugins.json), set the
   plugin's `version` and `file` to the new build and its `sha256` to the
   output of `curl -fsSL <url> | sha256sum`.
2. Copy `version` and `sha256` to the same plugin in the e2e harness and
   [`mc-harness`](packages/mc-harness/src/pins.ts) pins.
3. For GrimAC, also move the Gradle pins the pull request body names.
4. Run the pin tests. They fail until every copy agrees and `version` matches
   the URL:

   ```bash
   cd packages/the-storm
   bun --no-install --bun vitest --config ../../vitest.config.ts run tests/pins.test.ts
   cd ../mc-harness
   bun --no-install --bun vitest --config ../../vitest.config.ts run test/pins.test.ts
   ```

The image build checks `sha256` when it downloads each plugin.

## Take a release under 30 days old

An update sweep uses a **30-day normal cutoff**—taking releases published at
least 30 full days ago, so that others can find a compromised release first. A
sweep moves software because newer versions exist: Renovate, the automated
bundles, or a bulk bump. The limit covers transitive versions and rebuilt image
digests, and a sweep holds any release whose date is unknown.

Three standing exceptions apply during an update sweep:

- **Security fixes:** Releases under 30 days old may be accelerated when they
  fix a real, applicable security advisory. Prefer the minimum patched version
  over an unnecessary breaking major when the current line is already patched.
- **Talos and Kubernetes:** Cluster OS and Kubernetes releases may occasionally
  be accelerated early when explicitly authorized, paired with the matching
  live cluster upgrade and gated on The Storm (TSMC) having zero players online
  before rebooting `torvalds`.
- **Re-evaluating intentional holds:** On each sweep, re-check documented holds
  (in `renovate.json`, `catalog.json`, and Tracker) in case upstream blockers
  or requirements have changed. Permanently frozen provenance pins (such as
  published archival world-overview tools) stay `"managed": false` and are
  never re-rendered.

A targeted install or update, where someone chose that software, may always use
the latest version and the new dependencies it needs. Two checks need to be told:

- For a tool tracked in `config/tool-pin-ages.json` (`.mise.toml`, `mise.lock`
  dated rebuilds, root `package.json` `devDependencies`, the dotfiles mise
  configs, `dotnet-tools.json`, Storm Gradle Java linters, the Storm Forum PHP
  image, or unmanaged `version-catalog` entries), name it when you record its
  date:

  ```bash
  bun run check-tool-pin-age --update --targeted <tool>
  ```

  Managed `packages/version-catalog/src/catalog.json` entries stay gated by
  Renovate's fail-closed `minimumReleaseAge: "30 days"` + `timestamp-required`
  policy (verified offline by `check-tool-pin-age`), so Renovate PRs for the
  catalog need no manual step.

- For a Bun package, turn the limit off for that one command. Packages already in
  the lockfile keep their versions:

  ```bash
  bun add <package>@latest --minimum-release-age=0
  ```

OS packages follow one date in `ci/scripts/apt-snapshot.sh`. Every Dockerfile that runs `apt` installs from the Debian or Ubuntu archive of that
day. Renovate proposes a newer date once it is 30 days old. To get a security fix
sooner, change the date by hand; every OS package moves with it.

## Related

- [Change an OpenTofu stack](/how-to/change-an-opentofu-stack/) covers provider
  pins, which are half upgrades of the same kind.
