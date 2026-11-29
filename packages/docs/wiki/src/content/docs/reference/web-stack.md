---
title: Web stack reference
description: Required, preferred, and conditional tools for first-party web frontends.
---

First-party web frontends share the following stack. The [console stack](/reference/console-stack/) adds requirements for operations consoles.

**Required** is the target for first-party web work. **Preferred** is the default when the capability is needed. **Conditional** applies only to the stated surface or capability. Existing implementations may be migrating toward this standard; a table entry does not by itself assert an automated check exists.

## Application and data

| Concern                           | Standard                                                                       | Status                                         |
| --------------------------------- | ------------------------------------------------------------------------------ | ---------------------------------------------- |
| Interactive applications          | React with TypeScript                                                          | Required                                       |
| Content sites                     | Astro or Starlight; React for interactive islands                              | Conditional                                    |
| Async data                        | TanStack Query, projected to `Loaded` from `@shepherdjerred/loaded`            | Required                                       |
| Rendering async states            | `LoadingBlock` from `@shepherdjerred/loaded/react.tsx` at a rendering boundary | Required                                       |
| Suspense                          | No React Suspense boundaries, `React.lazy`, or suspense query hooks            | Required                                       |
| First-party API                   | tRPC with `@trpc/tanstack-react-query`                                         | Required where both ends support tRPC          |
| Fixed protocols and external APIs | Protocol-specific transport with validated data and TanStack Query             | Conditional                                    |
| TypeScript application server     | Hono on Bun                                                                    | Preferred                                      |
| Application database              | Prisma on PostgreSQL                                                           | Preferred when a relational database is needed |
| Routing                           | TanStack Router with Zod validation for route inputs                           | Preferred for interactive applications         |
| Validation                        | Zod                                                                            | Required at untrusted data boundaries          |
| Runtime and build                 | Bun workspace, Vite, repository TypeScript toolchain                           | Required for applicable packages               |

| Data behavior                   | Standard                                                                                                                                                                      |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Required data                   | `Loaded.fromQuery` and `LoadingBlock` at the smallest region that needs the resource.                                                                                         |
| Independent data                | Progressive rendering with `Loaded` and error feedback local to each region.                                                                                                  |
| Ordinary refresh failure        | Cached data with a visible stale notice.                                                                                                                                      |
| Authoritative denial or absence | A typed cached outcome projected with `Loaded.fromQuery` and `Loaded.flatMap`, mapping unavailable outcomes to `Loaded.failed`. A failed retry keeps the prior record hidden. |
| Fresh authorization decision    | Strict or fresh state gates before protected children mount. Keys use the applicable identity and resource scope.                                                             |
| Large browser components        | Query-backed dynamic imports, with an offline-capable network mode when a service worker can deliver the chunk.                                                               |

## Async engine exceptions

| Surface                  | Engine ownership and verification                                                                                                                                   |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| TaskNotes Web            | The workspace sync engine owns IndexedDB, outbox replay, and cursor ordering. Coverage includes offline startup, editing, and replay.                               |
| Streambot                | The room client owns event subscriptions and connection state. Coverage includes reconnect and room changes.                                                        |
| Arcade and Discord Plays | Game sockets own ordered game state and controller input. Pokémon status shares the socket protocol. Coverage includes snapshot recovery, disconnect, and sign-out. |
| Scout                    | The SSE client owns live updates and stream lifecycles. Coverage includes reconnection and scope changes.                                                           |
| Artifacts and Tracker    | The live clients own event delivery and cache invalidation. Coverage includes reconnection and resource invalidation.                                               |

Engine snapshots use the same UI renderability rules. Independent snapshots, reads, and bounded writes use Query when the protocol supports a request and response.

## Interface

| Concern                       | Standard                                                                   | Status                                                          |
| ----------------------------- | -------------------------------------------------------------------------- | --------------------------------------------------------------- |
| Styling                       | Plain CSS and existing design tokens                                       | Preferred for new work; existing styling outside Hub may remain |
| Accessible primitives         | Base UI (`@base-ui/react`)                                                 | Preferred for new work                                          |
| Accessibility                 | Semantic HTML, keyboard operation, and accessible names                    | Required                                                        |
| Operations console components | `@shepherdjerred/console-ui`                                               | Required for operations consoles                                |
| Forms                         | TanStack Form with Zod                                                     | Preferred                                                       |
| Tables and long lists         | TanStack Table and TanStack Virtual                                        | Preferred when needed                                           |
| Charts                        | uPlot                                                                      | Preferred when needed                                           |
| Drag and drop                 | dnd-kit                                                                    | Preferred when needed                                           |
| Markdown                      | react-markdown and remark-gfm                                              | Preferred when needed                                           |
| Code editing                  | Monaco                                                                     | Preferred when needed                                           |
| Dates                         | Temporal for date math; `Intl` for display                                 | Preferred                                                       |
| Icons                         | lucide-react                                                               | Preferred                                                       |
| Browser features              | Baseline Widely Available; project browser support rules govern newer APIs | Required                                                        |

## Verification

| Concern                          | Standard                                                 | Status                                                   |
| -------------------------------- | -------------------------------------------------------- | -------------------------------------------------------- |
| Unit and browser component tests | Vitest; browser mode for browser behavior                | Preferred                                                |
| Accessibility                    | axe alongside browser tests                              | Preferred                                                |
| Component examples               | Storybook                                                | Conditional when a project maintains a component catalog |
| Full-application flows           | Playwright                                               | Conditional when full-app coverage is needed             |
| Visual changes                   | Render and inspect at relevant desktop and mobile widths | Required                                                 |
| Local and CI checks              | Package focused checks and affected E2E requirements     | Required                                                 |

The [CI test tiers](/reference/ci-test-tiers/) define execution and coverage of the repository's test lanes.

## Automated coverage

| Check                  | Coverage                                                                                                                                     |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Console stack          | Declared dependencies and catalog versions for the listed operations consoles; see the [console stack reference](/reference/console-stack/). |
| React Suspense ratchet | Authored Suspense boundaries, lazy components, and suspense query hooks in package source; existing occurrences are tracked in a baseline.   |

Other stack choices rely on review and the checks of the affected package.
