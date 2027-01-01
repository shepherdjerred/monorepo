# @shepherdjerred/swift-config

The shared SwiftLint rules, in [`.swiftlint.base.yml`](.swiftlint.base.yml).

A tree opts in with its own `.swiftlint.yml`:

```yaml
parent_config: ../swift-config/.swiftlint.base.yml
strict: true
```

The tree file holds only what belongs to that tree, such as `excluded` paths and
a baseline. State `strict: true` there: SwiftLint does not inherit it through
`parent_config`.

Using a tree today:

| Tree                            | Configuration                                 |
| ------------------------------- | --------------------------------------------- |
| `packages/errors-swift`         | `.swiftlint.yml`                              |
| `packages/iris-ios`             | `.swiftlint.yml`                              |
| `packages/macos-cross-compiler` | `.swiftlint.yml`                              |
| `packages/macos-machine-vitals` | `.swiftlint.yml`                              |
| `packages/tasknotes-macos`      | `.swiftlint.yml`, plus `Tests/.swiftlint.yml` |
| `packages/tasks-for-obsidian`   | `ios/.swiftlint.yml`                          |
| `scripts/onepassword`           | `.swiftlint.yml`                              |

The file name starts with a dot so that `check-config-suppressions` records
every relaxation in it.

Add the shared file to the Turbo `inputs` of every task that reads it. The CI
image and `ci/scripts/swiftlint/bootstrap.sh` also verify the SwiftLint runtime
against it.

## Formatting

Layout belongs to `swift-format`, configured once in the root
[`.swift-format`](../../.swift-format): 4-space indent, 100 columns, every rule
named on or off. `bun run swift-format` checks every tracked Swift file outside
`sandbox/`, and `bun run swift-format --fix` rewrites them. It fails on a second
`.swift-format`, on a `.swift-format-ignore`, and on a rule the root file does
not name.

CI's version decides. It is the one in the Swift image that builds SwiftLint
(`builderImage` in `ci/scripts/swiftlint/pins.json`), and Linux must run exactly
that. A Mac runs the version in its Xcode and prints a line when it differs.
