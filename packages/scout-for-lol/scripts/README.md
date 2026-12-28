# Scout for LoL Scripts

Automation for the Scout package.

During a release, the production and beta bucket builds share a private
temporary directory for Open Graph cards. The beta build can reuse a raw
production PNG when the page metadata, rendering options and fonts match.
Each build checks its own page paths and pixels and gets its own archive
digest. Release preparation removes the directory even if a build fails.
Standalone builds render every card locally.

## Script Index

| Script                 | Purpose                                                                                   |
| ---------------------- | ----------------------------------------------------------------------------------------- |
| `build-bucket.ts`      | Merged Astro site + Vite SPA build for the `scout-for-lol.com` deploy bucket              |
| `check-asset-sizes.ts` | Enforces size limits on committed assets (`bun run check:assets`)                         |
| `contract-hash.ts`     | Deterministic hash of the sources defining the frontend ↔ backend tRPC contract           |
| `dev-db-pull.ts`       | Copies a beta or prod Scout Postgres database into a local dev database (`dev:db-pull`)   |
| `dev-web.ts`           | Local backend + web SPA dev environment (`--no-backend-watch` for stable browser testing) |
| `migration-core.ts`    | Shared helpers for the scripts above (secret checks and CLI flag parsing)                 |

`*.test.ts` files are the tests for these scripts (`bun run test ./scripts` from
the Scout package root).
