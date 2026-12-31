import { defineArchitecture } from "@shepherdjerred/architecture";

export default defineArchitecture({
  boundaries: [
    {
      name: "shared-is-contract-only",
      comment:
        "Wire contracts, schemas, and shared helpers stay usable from both browser and server without browser or bootstrap imports.",
      from: "shared",
      to: ["client", "config"],
    },
    {
      name: "shared-does-not-import-server-runtime",
      comment:
        "Shared wire contracts may import only the tRPC router types from server (shared/trpc-contract.ts), never server runtime code.",
      from: "shared",
      to: ["server"],
      typeImports: "exempt",
    },
    {
      name: "client-imports-contract-only",
      comment:
        "The browser SPA talks to the backend over tRPC using shared contracts only; importing server or bootstrap modules leaks server code into the browser bundle.",
      from: "client",
      to: ["server", "config"],
    },
    {
      name: "server-does-not-depend-on-client",
      comment:
        "Server modules stay independent of React browser modules; composition roots wire SSR via dependency injection.",
      from: "server",
      to: ["client"],
      tests: "exempt",
    },
    {
      name: "config-is-bootstrap-only",
      comment:
        "Bootstrap and behavior configuration stays below transports, server subservices, and browser code.",
      from: "config",
      to: [
        "client",
        "server/trpc",
        "server/categorizer",
        "server/chrono",
        "server/content-resolver",
        "server/hn-proxy",
        "server/hn-upstream",
        "server/users",
      ],
    },
    {
      name: "hn-upstream-is-leaf-adapter",
      comment:
        "Upstream Hacker News (Firebase/Algolia) readers and caches stay leaf adapters below proxy, content resolution, domain services, and tRPC.",
      from: "server/hn-upstream",
      to: [
        "server/hn-proxy",
        "server/content-resolver",
        "server/chrono",
        "server/categorizer",
        "server/users",
        "server/trpc",
        "config",
      ],
    },
    {
      name: "hn-proxy-stays-below-services",
      comment:
        "The authenticated HN write proxy stays an adapter below content resolution, domain services, and tRPC.",
      from: "server/hn-proxy",
      to: [
        "server/content-resolver",
        "server/chrono",
        "server/categorizer",
        "server/users",
        "server/trpc",
        "config",
      ],
    },
    {
      name: "content-resolver-stays-below-services",
      comment:
        "Article and mirror content resolution stays below categorizer, chrono, user threads, proxy, and tRPC.",
      from: "server/content-resolver",
      to: [
        "server/hn-proxy",
        "server/chrono",
        "server/categorizer",
        "server/users",
        "server/trpc",
        "config",
      ],
    },
    {
      name: "chrono-stays-below-trpc",
      comment:
        "Chronological ranking and selection logic stays below tRPC and independent of sibling domain services.",
      from: "server/chrono",
      to: [
        "server/hn-proxy",
        "server/content-resolver",
        "server/categorizer",
        "server/users",
        "server/trpc",
      ],
    },
    {
      name: "categorizer-stays-below-trpc",
      comment:
        "Story categorization services stay below tRPC and independent of proxy, chrono, and user-thread services.",
      from: "server/categorizer",
      to: ["server/hn-proxy", "server/chrono", "server/users", "server/trpc"],
    },
    {
      name: "users-stays-below-trpc",
      comment:
        "User thread and list services stay below tRPC and independent of proxy, content resolution, chrono, and categorizer.",
      from: "server/users",
      to: [
        "server/hn-proxy",
        "server/content-resolver",
        "server/chrono",
        "server/categorizer",
        "server/trpc",
        "config",
      ],
    },
  ],
  owners: [
    {
      name: "index-is-an-entry-point",
      comment:
        "The production server entry point. Importing it from inside the package would start servers or close a cycle.",
      module: "index",
    },
    {
      name: "fixture-server-is-an-entry-point",
      comment:
        "The local fixture development server entry point. Product code must not import it.",
      module: "fixture-server",
      tests: "exempt",
    },
    {
      name: "smoke-is-for-index",
      comment:
        "The compiled-binary smoke check. Only the production entry point may invoke it.",
      module: "smoke",
      allowedFrom: ["index"],
    },
    {
      name: "observability-is-for-index",
      comment:
        "Process-wide OpenTelemetry and error reporting bootstrap. Only the production entry point may initialize it.",
      module: "observability",
      allowedFrom: ["index"],
      tests: "exempt",
    },
    {
      name: "db-is-for-prisma-store",
      comment:
        "The PostgreSQL driver adapter belongs to Prisma store wiring and integration test setup only.",
      module: "db",
      allowedFrom: [
        "server/store-prisma-categories.ts",
        "server/store-test-database.ts",
      ],
    },
    {
      name: "entry-server-is-for-entrypoints",
      comment:
        "The React SSR renderer is wired only at composition roots so server modules stay decoupled from client code.",
      module: "client/entry-server",
      allowedFrom: ["index", "fixture-server"],
      tests: "exempt",
    },
    {
      name: "memory-store-is-for-entrypoints",
      comment:
        "The in-memory store loses every write on restart. Only composition roots and tests may instantiate it.",
      module: "server/store-memory",
      allowedFrom: ["index", "fixture-server", "smoke"],
      tests: "exempt",
    },
    {
      name: "store-test-database-is-for-tests",
      comment:
        "Integration test database provisioning helper. Product code must not ship it.",
      module: "server/store-test-database",
      tests: "exempt",
    },
    {
      name: "content-resolver-testing-is-for-tests",
      comment:
        "Fake fetch and fixture helpers for content-resolver tests. Product code must not ship them.",
      module: "server/content-resolver/testing",
      tests: "exempt",
    },
  ],
});
