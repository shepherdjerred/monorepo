import { defineArchitecture } from "@shepherdjerred/architecture";

type LayerSpec = readonly [
  name: string,
  from: string,
  forbiddenTargets: readonly string[],
  comment: string,
];

const STORM_STATS_LAYER_SPECS: readonly LayerSpec[] = [
  [
    "shared-is-pure",
    "shared",
    [
      "web",
      "client",
      "next",
      "rendering",
      "server",
      "seed-demo",
      "smoke",
      "index",
    ],
    "Shared wire contracts, Zod schemas, and domain helpers stay pure without browser, build-time rendering, server, demo seeding, smoke, or entrypoint imports.",
  ],
  [
    "web-is-shared-browser-only",
    "web",
    ["client", "next", "rendering", "server", "seed-demo", "smoke", "index"],
    "Shared browser utilities under web/ stay below both SPA frontends (client/ and next/) without importing either frontend, rendering, server, demo seeding, smoke, or entrypoint modules.",
  ],
  [
    "client-is-browser-only",
    "client",
    ["next", "server", "rendering", "seed-demo", "smoke", "index"],
    "Legacy browser SPA code communicates with the backend over HTTP using shared contracts and web/ helpers only, never importing the redesigned next/ SPA, server, build-time chrome rendering, demo seeding, smoke, or process entry points.",
  ],
  [
    "client-components-do-not-import-views",
    "client/components",
    ["client/views"],
    "Reusable UI components under client/components/ stay below page views under client/views/.",
  ],
  [
    "next-is-browser-only",
    "next",
    ["client", "server", "seed-demo", "smoke", "index"],
    "Redesigned browser SPA code under next/ uses shared contracts and web/ helpers only, never importing the legacy client/ SPA, server, demo seeding, smoke, or process entry points.",
  ],
  [
    "rendering-is-build-time-only",
    "rendering",
    ["web", "client", "next", "server", "seed-demo", "smoke", "index"],
    "Build-time HTML chrome rendering uses storm-theme and chrome templates without importing browser SPAs, server, demo seeding, smoke, or runtime entry points.",
  ],
  [
    "server-does-not-depend-on-client",
    "server",
    ["web", "client", "next", "rendering", "smoke", "index"],
    "Backend server, persistence, ingest, and query modules never import browser SPA code, build-time chrome rendering, smoke probes, or the process entrypoint.",
  ],
  [
    "server-ingest-does-not-depend-on-reads-or-demo",
    "server/ingest",
    ["server/queries", "server/read", "server/explore", "server/demo"],
    "Write-side ingest handlers stay decoupled from read-side queries, HTTP read routes, explore analytics, and demo generators.",
  ],
  [
    "server-queries-do-not-depend-on-ingest-routes-or-demo",
    "server/queries",
    ["server/ingest", "server/read", "server/explore", "server/demo"],
    "Read-side SQLite queries stay below HTTP read routes and decoupled from write-side ingest, explore analytics, and demo generators.",
  ],
  [
    "server-demo-is-isolated",
    "server/demo",
    [
      "server/ingest",
      "server/queries",
      "server/read",
      "server/explore",
      "server/connection",
      "server/staff-records",
    ],
    "Demo data generators produce synthetic batches and skin stubs without coupling to live ingest, query, read-route, explore, connection, or staff-record subsystems.",
  ],
  [
    "server-read-routes-use-store-facade",
    "server/read",
    [
      "server/ingest",
      "server/queries",
      "server/demo",
      "server/explore",
      "server/connection",
      "server/staff-records",
    ],
    "HTTP read routes read through StormStatsStore rather than reaching directly into ingest writers, raw query modules, demo generators, or sibling feature subsystems.",
  ],
  [
    "server-explore-is-isolated",
    "server/explore",
    [
      "server/ingest",
      "server/queries",
      "server/read",
      "server/demo",
      "server/connection",
      "server/staff-records",
    ],
    "Explore analytics stays decoupled from ingest writers, core query modules, read routes, demo generators, connection diagnostics, and staff-record retention.",
  ],
  [
    "server-connection-is-isolated",
    "server/connection",
    [
      "server/ingest",
      "server/queries",
      "server/read",
      "server/demo",
      "server/explore",
      "server/staff-records",
    ],
    "Connection diagnostics stays self-contained without importing ingest, queries, read routes, demo generators, explore analytics, or staff-record retention.",
  ],
  [
    "server-staff-records-is-isolated",
    "server/staff-records",
    [
      "server/ingest",
      "server/queries",
      "server/read",
      "server/demo",
      "server/explore",
      "server/connection",
    ],
    "Staff retention and record routes stay self-contained without importing ingest, queries, read routes, demo generators, explore analytics, or connection diagnostics.",
  ],
  [
    "seed-demo-uses-store-and-demo-generators",
    "seed-demo",
    [
      "web",
      "client",
      "next",
      "rendering",
      "smoke",
      "index",
      "server/ingest",
      "server/queries",
      "server/read",
      "server/explore",
      "server/connection",
      "server/staff-records",
    ],
    "Demo seeding builds synthetic batches via server/demo/ and feeds them through StormStatsStore without importing browser code, rendering, smoke, entrypoint, or internal server subsystems.",
  ],
  [
    "smoke-is-standalone",
    "smoke",
    [
      "shared",
      "web",
      "client",
      "next",
      "rendering",
      "server",
      "seed-demo",
      "index",
    ],
    "The production smoke probe exercises live HTTP listeners using only the wire contract JSON without importing application modules.",
  ],
  [
    "index-does-not-depend-on-client",
    "index",
    ["web", "client", "next", "rendering", "seed-demo"],
    "The process entrypoint boots the server and smoke probe without importing browser SPA code, build-time chrome rendering, or demo seeding directly.",
  ],
];

export default defineArchitecture({
  boundaries: STORM_STATS_LAYER_SPECS.map(([name, from, to, comment]) => ({
    name,
    comment,
    from,
    to: [...to],
  })),
  owners: [
    {
      name: "index-is-an-entry-point",
      comment:
        "Process entrypoint (src/index.ts). Internal product code must not import it.",
      module: "index",
    },
    {
      name: "client-main-is-an-entry-point",
      comment:
        "Browser SPA mount entrypoint (src/client/main.tsx). Internal product code must not import it.",
      module: "client/main",
    },
    {
      name: "next-main-is-an-entry-point",
      comment:
        "Redesigned browser SPA mount entrypoint (src/next/main.tsx). Internal product code must not import it.",
      module: "next/main",
    },
    {
      name: "next-testing-is-test-only",
      comment:
        "Browser test harness for the redesigned site (src/next/testing/). Production code must not import it.",
      module: "next/testing",
      tests: "exempt",
    },
    {
      name: "rendering-is-vite-build-only",
      comment:
        "Build-time HTML chrome renderer invoked only from vite.config.ts and the browser test harness in next/testing/.",
      module: "rendering",
      allowedFrom: ["next/testing"],
      tests: "exempt",
    },
    {
      name: "smoke-is-owned-by-index",
      comment:
        "Self-test HTTP smoke probe is invoked only by the process entrypoint (src/index.ts).",
      module: "smoke",
      allowedFrom: ["index"],
    },
    {
      name: "seed-demo-is-owned-by-server-bootstrap",
      comment:
        "Demo data seeding is wired only by server startup (server/index.ts) and test-harness.ts.",
      module: "seed-demo",
      allowedFrom: ["server/index", "server/test-harness"],
      tests: "exempt",
    },
  ],
});
