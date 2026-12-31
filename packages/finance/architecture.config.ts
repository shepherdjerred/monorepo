import { defineArchitecture } from "@shepherdjerred/architecture";

export default defineArchitecture({
  boundaries: [
    {
      name: "engine-is-pure",
      comment:
        "Pure financial calculations do not depend on connectors, enrichment, import, server, client, or runtime infrastructure.",
      from: "engine",
      to: [
        "connectors",
        "enrichment",
        "import",
        "server",
        "client",
        "config",
        "db",
        "observability",
      ],
    },
    {
      name: "connectors-are-independent",
      comment:
        "External provider ports and adapters stay decoupled from HTTP server, browser UI, and other domain pipelines.",
      from: "connectors",
      to: [
        "enrichment",
        "import",
        "server",
        "client",
        "config",
        "db",
        "observability",
      ],
    },
    {
      name: "enrichment-is-transport-agnostic",
      comment:
        "Vendor email parsing and 3-tier categorization stay below HTTP server, browser UI, and database wiring.",
      from: "enrichment",
      to: [
        "connectors",
        "import",
        "server",
        "client",
        "config",
        "db",
        "observability",
      ],
    },
    {
      name: "documents-are-transport-agnostic",
      comment:
        "Parsing imported files and matching them to transactions stays below HTTP server, browser UI, and database wiring.",
      from: "documents",
      to: ["connectors", "server", "client", "config", "db", "observability"],
    },
    {
      name: "import-is-transport-agnostic",
      comment:
        "Monarch CSV import parsing and account inference stay pure and independent of HTTP server, UI, and database wiring.",
      from: "import",
      to: [
        "connectors",
        "enrichment",
        "server",
        "client",
        "config",
        "db",
        "observability",
      ],
    },
    {
      name: "config-is-leaf",
      comment:
        "Bootstrap and behavior configuration stays at the bottom of the module graph.",
      from: "config",
      to: [
        "engine",
        "connectors",
        "enrichment",
        "import",
        "server",
        "client",
        "db",
        "observability",
      ],
    },
    {
      name: "db-is-leaf",
      comment:
        "Database adapter factory stays independent of application layers.",
      from: "db",
      to: [
        "engine",
        "connectors",
        "enrichment",
        "import",
        "server",
        "client",
        "config",
        "observability",
      ],
    },
    {
      name: "observability-depends-on-config-only",
      comment:
        "Telemetry and error reporting depend only on bootstrap config, never on business or transport layers.",
      from: "observability",
      to: [
        "engine",
        "connectors",
        "enrichment",
        "import",
        "server",
        "client",
        "db",
      ],
    },
    {
      name: "server-does-not-depend-on-client",
      comment: "Server runtime cannot import browser React components.",
      from: "server",
      to: ["client"],
    },
    {
      name: "client-does-not-import-server-runtime",
      comment:
        "Browser bundle uses type-only router contracts, never server runtime implementations.",
      from: "client",
      to: ["server"],
      typeImports: "exempt",
    },
    {
      name: "client-does-not-import-backend-layers",
      comment:
        "Browser UI never imports backend connectors, enrichment, CSV importers, config, DB, or server observability.",
      from: "client",
      to: [
        "connectors",
        "documents",
        "enrichment",
        "import",
        "config",
        "db",
        "observability",
      ],
    },
  ],
  owners: [
    {
      name: "index-is-an-entry-point",
      comment: "Service entry point that starts the HTTP server.",
      module: "index",
    },
  ],
});
