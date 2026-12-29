# Script kit

`@shepherdjerred/script-kit` holds the small, self-contained script helpers that
product packages share with repository tooling. It is a leaf workspace: it has
no workspace dependencies, so editing Delivery, the ops model or the version
catalog never invalidates a package that only needs these helpers.

| Export                     | Purpose                                                              |
| -------------------------- | -------------------------------------------------------------------- |
| `./run-temporal-node.ts`   | Run a Temporal replay script under the mise-pinned Node binary       |
| `./temporal-replay.ts`     | Replay Workflow histories and build operator connection options      |
| `./temporal-tend-lease.ts` | Acquire a `toolkit tend` lease for a locally started Temporal server |
| `./commit-message.ts`      | Validate commit messages against the repository's types and scopes   |

Run `bun run ensure-prisma-engines` here, in `scripts/`, or at the repository
root to prepare every installed Prisma engine under one repository-wide lock.
Turbo runs this command before code generation even on a cache hit. Keeping
it in Script Kit lets unrelated changes to `scripts/turbo.json` reuse cached
generator results.

Add a helper here only when it imports no other workspace package. Helpers that
need Delivery, the ops model or the version catalog belong in `scripts/`
(`@shepherdjerred/root-scripts`), which depends on this package.

```bash
bunx turbo run build typecheck test lint --filter=@shepherdjerred/script-kit
```
