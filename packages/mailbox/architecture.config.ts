import { defineArchitecture } from "@shepherdjerred/architecture";

export default defineArchitecture({
  boundaries: [
    {
      name: "auth-is-standalone",
      comment:
        "Token scope verification stays independent of server and transport layers.",
      from: "auth",
      to: ["server", "transport"],
    },
    {
      name: "transport-does-not-depend-on-server",
      comment: "Mail transport adapters do not depend on HTTP/tRPC wiring.",
      from: "transport",
      to: ["server"],
    },
    {
      name: "sync-does-not-depend-on-server",
      comment:
        "Storage and sync engine stay independent of HTTP/tRPC server wiring.",
      from: "sync",
      to: ["server"],
    },
    {
      name: "finance-rules-are-standalone",
      comment: "Both the sync and server layers use the finance mail rules.",
      from: "finance",
      to: ["server", "sync"],
    },
    {
      name: "config-does-not-depend-on-server",
      comment: "Bootstrap config stays independent of HTTP/tRPC handlers.",
      from: "config",
      to: ["server", "transport"],
    },
    {
      name: "db-does-not-depend-on-server",
      comment: "Database bootstrap stays independent of HTTP/tRPC handlers.",
      from: "db",
      to: ["server", "transport"],
    },
    {
      name: "observability-does-not-depend-on-server",
      comment: "Telemetry setup stays independent of HTTP/tRPC handlers.",
      from: "observability",
      to: ["server", "transport"],
    },
    {
      name: "server-does-not-depend-on-index",
      comment:
        "HTTP/tRPC server handlers never import the process entry point.",
      from: "server",
      to: ["index"],
    },
    {
      name: "server-test-helpers-does-not-depend-on-index",
      comment: "Test fixture helpers never import the production entry point.",
      from: "server-test-helpers",
      to: ["index"],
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
