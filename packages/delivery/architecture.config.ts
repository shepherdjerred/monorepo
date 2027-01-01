import { defineArchitecture } from "@shepherdjerred/architecture";

/**
 * Directional layer boundaries and entry-point/test-harness owners for
 * `@shepherdjerred/delivery`.
 *
 * Layer hierarchy:
 *   shared -> (type-only to server)
 *   domain -> shared
 *   infrastructure -> domain, shared
 *   server -> infrastructure, domain, shared
 *   client -> shared (with client/shell, client/forms, client/model below client/routes)
 *   testing -> server, infrastructure, domain, shared (no client)
 */
export default defineArchitecture({
  boundaries: [
    {
      name: "shared-is-contract-only",
      comment:
        "Wire contracts, schemas, model contracts, client wrappers, and operation IDs stay usable from both browser and server without domain, infrastructure, client, or testing imports.",
      from: "shared",
      to: ["domain", "infrastructure", "client", "testing"],
      tests: "exempt",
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
      name: "domain-is-pure",
      comment:
        "Pure domain logic depends only on shared contracts and stays free of I/O adapters, server transports, browser code, and test helpers.",
      from: "domain",
      to: ["infrastructure", "server", "client", "testing"],
    },
    {
      name: "infrastructure-stays-below-server",
      comment:
        "Infrastructure adapters, storage, and Delivery operations stay below HTTP/tRPC server transports and browser SPA modules.",
      from: "infrastructure",
      to: ["server", "client"],
      tests: "exempt",
    },
    {
      name: "server-does-not-depend-on-client",
      comment:
        "Server HTTP and tRPC transport modules stay independent of React browser SPA modules.",
      from: "server",
      to: ["client"],
    },
    {
      name: "client-imports-shared-only",
      comment:
        "The browser SPA talks to the backend over tRPC using shared contracts only; importing domain, infrastructure, server, or test modules leaks backend code into the browser bundle.",
      from: "client",
      to: ["domain", "infrastructure", "server", "testing"],
      tests: "exempt",
    },
    {
      name: "client-shell-stays-below-features",
      comment:
        "App shell chrome, navigation, shortcuts, and theme helpers stay below feature components, forms, and routes.",
      from: "client/shell",
      to: ["client/components", "client/forms", "client/routes"],
    },
    {
      name: "client-forms-stays-below-model-and-routes",
      comment:
        "Reusable approval and decision forms stay below shell chrome, model views, and routes.",
      from: "client/forms",
      to: ["client/shell", "client/model", "client/routes"],
    },
    {
      name: "client-model-stays-below-routes",
      comment:
        "Client model presentation views stay below shell chrome and route pages.",
      from: "client/model",
      to: ["client/shell", "client/routes"],
    },
    {
      name: "testing-does-not-depend-on-client",
      comment:
        "Server test harnesses and fixtures stay independent of browser SPA modules.",
      from: "testing",
      to: ["client"],
    },
  ],
  owners: [
    {
      name: "delivery-class-at-composition-roots",
      comment:
        "Take DeliveryContext (infrastructure/delivery-context.ts). Only the server, test support and forum seed data use the assembled Delivery class, which imports every operation.",
      module: "infrastructure/delivery",
      allowedFrom: ["server", "testing", "infrastructure/forum/fixtures"],
      tests: "exempt",
    },
    {
      name: "server-index-is-an-entry-point",
      comment:
        "The production server entry point. Importing it from inside the package would execute startup logic or close a cycle.",
      module: "server/index",
    },
    {
      name: "server-smoke-is-for-server-index",
      comment:
        "The compiled-binary smoke check. Only server/index.ts may invoke it.",
      module: "server/smoke",
      allowedFrom: ["server/index.ts"],
    },
    {
      name: "server-shutdown-is-for-server-index",
      comment:
        "Graceful server shutdown wiring. Only server/index.ts and tests may import it.",
      module: "server/shutdown",
      allowedFrom: ["server/index.ts"],
      tests: "exempt",
    },
    {
      name: "client-main-is-an-entry-point",
      comment:
        "The browser SPA entry point mounted by index.html. Modules must not import it.",
      module: "client/main",
    },
    {
      name: "client-report-errors-is-for-client-main",
      comment:
        "Global browser error reporting bootstrap. Only client/main.tsx may import it.",
      module: "client/report-errors",
      allowedFrom: ["client/main.tsx"],
    },
    {
      name: "client-router-is-for-client-main",
      comment:
        "Top-level router and SPA composition root. Only client/main.tsx, TanStack Router's type registration, and tests may import it.",
      module: "client/router",
      allowedFrom: ["client/main.tsx", "client/router-register.d.ts"],
      tests: "exempt",
    },
    {
      name: "client-test-router-is-for-tests",
      comment:
        "Test-only browser router helper. Production code must not import it.",
      module: "client/test-router",
      tests: "exempt",
    },
    {
      name: "trpc-test-harness-is-for-tests",
      comment:
        "Test-only tRPC server harness. Production code must not import it.",
      module: "server/trpc/trpc-test-harness",
      tests: "exempt",
    },
    {
      name: "forum-fixtures-is-for-testing",
      comment:
        "Forum seed fixtures. Only testing modules and tests may import them.",
      module: "infrastructure/forum/fixtures",
      allowedFrom: ["testing"],
      tests: "exempt",
    },
    {
      name: "testing-is-for-tests-and-fixtures",
      comment:
        "Test harnesses, fixtures, and seeds. Production server/client code must not ship them; only test harnesses, fixture seeds, and tests may import them.",
      module: "testing",
      allowedFrom: [
        "infrastructure/forum/fixtures.ts",
        "server/trpc/trpc-test-harness.ts",
      ],
      tests: "exempt",
    },
  ],
});
