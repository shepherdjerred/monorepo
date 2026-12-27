import { defineArchitecture } from "@shepherdjerred/architecture";

const architecture = defineArchitecture({
  boundaries: [
    {
      name: "engine-is-pure",
      comment:
        "Classification engine runs deterministically without mailbox transport, storage, orchestration, eval, server, or UI dependencies.",
      from: "engine",
      to: [
        "mailbox",
        "store",
        "service",
        "eval",
        "client",
        "server",
        "router",
        "db",
        "config",
        "observability",
      ],
    },
    {
      name: "mailbox-is-transport-only",
      comment:
        "Mailbox client adapts HTTP/SSE transport and only depends on engine contract types.",
      from: "mailbox",
      to: [
        "store",
        "service",
        "eval",
        "client",
        "server",
        "router",
        "db",
        "config",
        "observability",
      ],
    },
    {
      name: "store-is-persistence-only",
      comment:
        "Persistence repositories store verdicts, rules, and policies without mailbox, service, eval, server, or UI dependencies.",
      from: "store",
      to: [
        "mailbox",
        "service",
        "eval",
        "client",
        "server",
        "router",
        "db",
        "config",
        "observability",
      ],
    },
    {
      name: "service-does-not-depend-on-outer-layers",
      comment:
        "Service orchestration coordinates engine, mailbox, and store without eval, server, router, config, observability, or browser UI dependencies.",
      from: "service",
      to: [
        "eval",
        "client",
        "server",
        "router",
        "db",
        "config",
        "observability",
      ],
    },
    {
      name: "eval-is-offline-only",
      comment:
        "Offline evaluation scripts exercise the engine without live mailbox, store, service, server, or browser UI dependencies.",
      from: "eval",
      to: [
        "mailbox",
        "store",
        "service",
        "client",
        "server",
        "router",
        "db",
        "config",
        "observability",
      ],
    },
    {
      name: "client-does-not-import-backend-layers",
      comment:
        "The React SPA communicates over tRPC and must not import engine, mailbox, store, service, eval, server, db, config, or observability modules.",
      from: "client",
      to: [
        "engine",
        "mailbox",
        "store",
        "service",
        "eval",
        "server",
        "db",
        "config",
        "observability",
      ],
    },
    {
      name: "client-imports-router-types-only",
      comment:
        "The browser bundle may reference AppRouter types over tRPC, never runtime router code.",
      from: "client",
      to: ["router"],
      typeImports: "exempt",
    },
    {
      name: "config-is-leaf",
      comment:
        "Configuration schemas depend only on engine contract types, never runtime services, persistence, or UI.",
      from: "config",
      to: [
        "mailbox",
        "store",
        "service",
        "eval",
        "client",
        "server",
        "router",
        "db",
        "observability",
      ],
    },
    {
      name: "db-is-prisma-factory-only",
      comment:
        "Database bootstrap creates PrismaClient without importing application layers.",
      from: "db",
      to: [
        "engine",
        "mailbox",
        "store",
        "service",
        "eval",
        "client",
        "server",
        "router",
        "config",
        "observability",
      ],
    },
    {
      name: "observability-is-infrastructure-only",
      comment:
        "Telemetry setup reads bootstrap config only and must not import application layers or UI.",
      from: "observability",
      to: [
        "engine",
        "mailbox",
        "store",
        "service",
        "eval",
        "client",
        "server",
        "router",
        "db",
      ],
    },
    {
      name: "router-does-not-depend-on-server-or-client",
      comment:
        "tRPC procedures stay independent of HTTP server wiring, eval tooling, and browser UI.",
      from: "router",
      to: [
        "mailbox",
        "eval",
        "client",
        "server",
        "db",
        "config",
        "observability",
      ],
    },
    {
      name: "server-does-not-depend-on-client-or-eval",
      comment:
        "HTTP server serves compiled static assets without importing browser UI or offline eval modules.",
      from: "server",
      to: ["eval", "client", "db", "observability"],
    },
  ],
  owners: [
    {
      name: "index-is-an-entry-point",
      comment:
        "Service entry point that boots the server; importing it from inside would start the server or close a cycle.",
      module: "index",
    },
  ],
});

export default architecture;
