import { defineArchitecture } from "@shepherdjerred/architecture";

export default defineArchitecture({
  boundaries: [
    {
      name: "shared-is-contract-only",
      comment:
        "Wire contracts, schemas, workbook helpers, and shared state stay usable from both browser and server without domain, infrastructure, application, browser, or testing imports.",
      from: "shared",
      to: [
        "domain",
        "infrastructure",
        "application",
        "bridge",
        "viewer",
        "client",
        "testing",
      ],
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
        "Pure domain logic depends only on shared contracts and stays free of I/O adapters, application services, server transports, browser code, and test helpers.",
      from: "domain",
      to: [
        "infrastructure",
        "application",
        "server",
        "bridge",
        "viewer",
        "client",
        "testing",
      ],
    },
    {
      name: "infrastructure-stays-below-application",
      comment:
        "Infrastructure adapters (database, object store, config, change-hub, logging, metrics, agents-registry) stay below domain, application, server, and browser layers.",
      from: "infrastructure",
      to: ["domain", "application", "server", "bridge", "viewer", "client"],
    },
    {
      name: "application-stays-below-server",
      comment:
        "Application use-cases and views orchestrate shared, domain, and infrastructure while staying independent of HTTP/tRPC server transports and browser bundles.",
      from: "application",
      to: ["server", "bridge", "viewer", "client"],
    },
    {
      name: "server-does-not-depend-on-browser",
      comment:
        "Server transport modules stay independent of browser SPA, iframe bridge, and standalone viewer source modules.",
      from: "server",
      to: ["client", "bridge", "viewer"],
    },
    {
      name: "bridge-is-standalone-browser-script",
      comment:
        "The in-frame bridge is bundled as a self-contained classic IIFE for opaque-origin iframes and must not depend on shared, domain, server, or SPA modules.",
      from: "bridge",
      to: [
        "shared",
        "domain",
        "infrastructure",
        "application",
        "server",
        "viewer",
        "client",
        "testing",
      ],
      tests: "exempt",
    },
    {
      name: "viewer-imports-domain-only",
      comment:
        "The standalone sandboxed Mermaid viewer runs on the content origin and depends only on pure domain helpers.",
      from: "viewer",
      to: [
        "shared",
        "infrastructure",
        "application",
        "server",
        "bridge",
        "client",
        "testing",
      ],
    },
    {
      name: "client-imports-shared-and-domain-only",
      comment:
        "The browser SPA talks to the backend over tRPC using shared contracts and pure domain helpers; importing server, application, infrastructure, or test modules leaks server code into the browser bundle.",
      from: "client",
      to: [
        "infrastructure",
        "application",
        "server",
        "bridge",
        "viewer",
        "testing",
      ],
      tests: "exempt",
    },
    {
      name: "client-lib-stays-below-ui",
      comment:
        "Pure client utility helpers stay below data hooks, app shell chrome, threads, canvas, and pages.",
      from: "client/lib",
      to: [
        "client/data",
        "client/shell",
        "client/threads",
        "client/canvas",
        "client/pages",
      ],
    },
    {
      name: "client-lib-does-not-import-viewers-runtime",
      comment:
        "Client utility helpers may import only viewer types (client/lib/text-selection.ts), never viewer runtime components.",
      from: "client/lib",
      to: ["client/viewers"],
      typeImports: "exempt",
    },
    {
      name: "client-data-stays-below-ui",
      comment:
        "Client API, query, mutation, and live-stream hooks stay below app shell chrome, threads, viewers, canvas, and pages.",
      from: "client/data",
      to: [
        "client/shell",
        "client/threads",
        "client/viewers",
        "client/canvas",
        "client/pages",
      ],
    },
    {
      name: "client-shell-stays-below-features",
      comment:
        "App shell chrome, navigation, shortcuts, and theme helpers stay below threads, viewers, canvas, and pages.",
      from: "client/shell",
      to: ["client/threads", "client/viewers", "client/canvas", "client/pages"],
    },
    {
      name: "client-threads-stays-below-viewers-and-pages",
      comment:
        "Comment thread components stay below viewers, canvas, and pages, and independent of app shell chrome.",
      from: "client/threads",
      to: ["client/shell", "client/viewers", "client/canvas", "client/pages"],
    },
    {
      name: "client-viewers-stays-below-canvas-and-pages",
      comment:
        "Artifact content viewers stay reusable building blocks below canvas and pages.",
      from: "client/viewers",
      to: ["client/canvas", "client/pages"],
    },
    {
      name: "testing-does-not-depend-on-browser",
      comment:
        "Server test harnesses and fixtures stay independent of browser SPA, bridge, and viewer modules.",
      from: "testing",
      to: ["client", "bridge", "viewer"],
    },
  ],
  owners: [
    {
      name: "index-is-an-entry-point",
      comment:
        "The production CLI and server entry point. Importing it from inside the package would execute startup logic or close a cycle.",
      module: "index",
    },
    {
      name: "main-is-for-index",
      comment:
        "The production server startup module. Only src/index.ts may load it after Sentry initialization.",
      module: "main",
      allowedFrom: ["index"],
    },
    {
      name: "smoke-is-for-index",
      comment:
        "The compiled-binary smoke check. Only src/index.ts may invoke it.",
      module: "smoke",
      allowedFrom: ["index"],
    },
    {
      name: "dev-is-an-entry-point",
      comment:
        "The local development server entry point. Product code must not import it.",
      module: "dev",
    },
    {
      name: "client-main-is-an-entry-point",
      comment:
        "The browser SPA entry point mounted by index.html. Modules must not import it.",
      module: "client/main",
    },
    {
      name: "client-zod-config-is-for-client-main",
      comment:
        "Global Zod browser configuration side-effect module. Only client/main.tsx may import it.",
      module: "client/zod-config",
      allowedFrom: ["client/main"],
    },
    {
      name: "client-report-errors-is-for-client-main",
      comment:
        "Global browser error reporting bootstrap. Only client/main.tsx may import it.",
      module: "client/report-errors",
      allowedFrom: ["client/main"],
    },
    {
      name: "client-app-is-for-client-main",
      comment:
        "Top-level router and SPA composition root. Only client/main.tsx and tests may import it.",
      module: "client/app",
      allowedFrom: ["client/main"],
      tests: "exempt",
    },
    {
      name: "testing-is-for-tests-and-dev",
      comment:
        "Test harnesses, fixtures, and in-memory object store. Production server/client code must not ship them; only src/dev.ts and tests may import them.",
      module: "testing",
      allowedFrom: ["dev"],
      tests: "exempt",
    },
  ],
});
