import { defineArchitecture } from "@shepherdjerred/architecture";
import { everythingExcept } from "./architecture/layers.ts";

/**
 * The Facet sync server layers inward: `protocol/` (generated wire contract) ->
 * `v1/` (sync engine, recurrence, and store implementations) -> outer HTTP and
 * database adapters (`infrastructure/`, `routes/`, `middleware/`, `index.ts`).
 */
export default defineArchitecture({
  boundaries: [
    {
      name: "protocol-is-pure",
      comment:
        "Generated wire protocol types must remain pure data definitions with zero dependencies " +
        "on database adapters, sync handlers, routes, or middleware.",
      from: "protocol",
      to: ["infrastructure", "v1", "routes", "middleware"],
    },
    {
      name: "infrastructure-does-not-depend-on-http",
      comment:
        "Database bootstrap owns Prisma client construction only and must not import HTTP " +
        "routes, middleware, or v1 request handlers.",
      from: "infrastructure",
      to: ["v1", "routes", "middleware"],
    },
    {
      name: "v1-does-not-depend-on-outer-adapters",
      comment:
        "The `/api/v1` sync engine and stores accept an injected `PrismaClient` or run in " +
        "memory; reaching into database bootstrap, health routes, or global middleware couples " +
        "sync tests to process-global adapters.",
      from: "v1",
      to: ["infrastructure", "routes", "middleware"],
    },
    {
      name: "config-is-a-leaf",
      comment:
        "Settings are read before anything else exists, so reading them must not load an adapter or a route.",
      from: "config",
      to: ["protocol", "infrastructure", "v1", "routes", "middleware"],
    },
    {
      name: "metrics-is-a-leaf",
      comment:
        "Every layer records metrics, so whatever this module imports becomes a dependency of all of them.",
      from: "metrics",
      to: ["protocol", "infrastructure", "v1", "routes", "middleware"],
    },
    {
      name: "web-ui-is-a-leaf",
      comment:
        "Serves the built web client from disk and needs nothing from the sync engine.",
      from: "web-ui",
      to: ["protocol", "infrastructure", "v1", "routes", "middleware"],
    },
    {
      name: "middleware-wraps-every-request",
      comment:
        "Middleware runs before any route. It takes what it needs from the sync engine's " +
        "types and context, and must not build a database client or import a route.",
      from: "middleware",
      to: everythingExcept(
        "middleware",
        "config",
        "metrics",
        "protocol",
        "v1",
        "web-ui",
      ),
    },
    {
      name: "routes-take-their-dependencies",
      comment:
        "A route answers from what it is handed. Importing database bootstrap or " +
        "middleware would tie a handler to process-global adapters.",
      from: "routes",
      to: everythingExcept("routes", "config", "metrics", "protocol", "v1"),
    },
  ],
  owners: [
    {
      name: "index-is-an-entry-point",
      comment:
        "An entry point: it starts or exposes the package, so importing it from inside would run it or close a cycle.",
      module: "index",
      tests: "exempt",
    },
    {
      name: "app-is-composed-by-the-entry-point",
      comment:
        "Wires every route and middleware together. Anything below it would import its own caller.",
      module: "app",
      allowedFrom: ["index"],
      tests: "exempt",
    },
    {
      name: "bugsink-is-initialised-once",
      comment:
        "Starts error reporting for the process, which the entry point does once.",
      module: "bugsink",
      allowedFrom: ["index"],
    },
  ],
});
