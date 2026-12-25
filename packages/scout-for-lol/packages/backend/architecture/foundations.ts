import type { ArchitectureDefinition } from "@shepherdjerred/architecture/definition";
import { everythingExcept } from "./layers.ts";

/** Settings, instrumentation, shared services and stores: what features stand on. */
export const foundations = {
  boundaries: [
    {
      name: "configuration-is-a-leaf",
      comment:
        "`configuration/` parses the deployment's settings and is read during startup, before a " +
        "database connection, a Discord client or any feature exists. It has no imports of its " +
        "own and must keep none.",
      from: "configuration",
      to: everythingExcept("configuration"),
    },
    {
      name: "observability-is-a-leaf",
      comment:
        "Tracing and error reporting are installed before the thing they observe. Importing any " +
        "part of the application inverts that and makes instrumentation contingent on what it " +
        "is supposed to be watching.",
      from: "observability",
      to: everythingExcept("observability"),
    },
    {
      name: "logger-is-a-leaf",
      comment:
        "Every layer logs, `configuration/` included, so an import here would be a dependency " +
        "of the whole backend and would run before settings are parsed.",
      from: "logger",
      to: everythingExcept(),
    },
    {
      name: "bugsink-filters-only-recognize-errors",
      comment:
        "The error filter is installed before any subsystem starts. It may name the error " +
        "classes it drops, from the Riot client and the LLM budget, and nothing else.",
      from: "bugsink-filters",
      to: everythingExcept("league", "lib"),
    },
    {
      name: "alerts-read-metrics-only",
      comment:
        "`alerts/` turns provider failures into metric values that alert rules watch. A feature " +
        "import would make reporting a failure depend on the feature that failed.",
      from: "alerts",
      to: everythingExcept("alerts", "metrics"),
    },
    {
      name: "config-is-below-the-features-it-switches",
      comment:
        "`config/` reads live flags during startup and nearly every feature asks it for one. A " +
        "setting's type or default belongs in `configuration/`, not in the feature it controls.",
      from: "config",
      to: everythingExcept("config", "configuration", "metrics"),
    },
    {
      name: "utils-does-not-depend-on-the-application",
      comment:
        "`utils/` is at the bottom of the graph and is imported almost everywhere, so anything " +
        "it imports becomes a dependency of nearly every module in the backend. Only `metrics/` " +
        "is permitted, for the circuit breaker's counters.",
      from: "utils",
      to: everythingExcept("utils", "metrics", "configuration"),
    },
    {
      name: "metrics-does-not-depend-on-the-domain",
      comment:
        "Metric definitions are cross-cutting: every layer records to them. Reaching into a " +
        "feature to compute a metric couples the registry to that feature's startup order. " +
        "`database/` is permitted for pool gauges and `alerts/` for the rules built on top.",
      from: "metrics",
      to: everythingExcept("metrics", "alerts", "configuration", "database"),
    },
    {
      name: "lib-does-not-import-discord-or-http",
      comment:
        "`lib/` holds the services the web, Discord and Explore share. Importing the gateway " +
        "client, the HTTP server or a feature that calls it would tie each caller to another.",
      from: "lib",
      to: everythingExcept(
        "lib",
        "config",
        "configuration",
        "database",
        "explore",
        "league",
        "metrics",
        "progression",
        "report-lake",
        "reports",
        "scout-client",
        "storage",
        "temporal",
        "trpc",
        "utils",
        "voice-assistant",
      ),
    },
    {
      name: "database-does-not-depend-on-transports-or-the-domain",
      comment:
        "The Prisma layer is driven by the application, never the other way round. A repository " +
        "that reaches into `discord/`, `trpc/` or a feature slice cannot be used from a " +
        "migration script, a fixture or another slice without dragging that slice in behind it.",
      from: "database",
      to: everythingExcept(
        "database",
        "configuration",
        "lib",
        "metrics",
        "utils",
      ),
    },
    {
      name: "storage-does-not-depend-on-the-domain-or-transports",
      comment:
        "`storage/` is the S3 adapter layer: buckets, keys and object metadata. It is called by " +
        "the domain and must not call back into it. `report-lake/` is permitted because it is " +
        "the lake's on-disk layout, which is a storage concern rather than a feature.",
      from: "storage",
      to: everythingExcept(
        "storage",
        "metrics",
        "report-lake",
        "utils",
        "configuration",
      ),
    },
    {
      name: "report-store-does-not-depend-on-the-domain-or-transports",
      comment:
        "The report store persists and retrieves rendered reports. Like `storage/` it is a " +
        "persistence layer beneath the features that produce those reports, so it may reach the " +
        "lake and the object store but not the code that decides what to write.",
      from: "report-store",
      to: everythingExcept(
        "report-store",
        "metrics",
        "report-lake",
        "storage",
        "utils",
        "configuration",
      ),
    },
    {
      name: "durable-services-take-their-dependencies-as-arguments",
      comment:
        "`durable/` holds the typed match services the v1 pipeline calls: they run an injected " +
        "operation and record what it did in the durable tables, whose repositories and row " +
        "codecs sit under `database/durable/`. Every feature they coordinate — settlement, " +
        "progression, delivery, workflow starts — arrives as a callback, so the layer stays " +
        "callable from a Temporal Activity, a backfill script or a test without dragging a " +
        "Discord client or a Riot fetcher in behind it. Importing a feature slice directly is " +
        "what would end that, so only the persistence and metric layers are reachable from " +
        "here. Note the name is about durability, not about the `application` RUNTIME ROLE in " +
        "`configuration/runtime-role.ts`: these services run under whichever role executes the " +
        "write, which is usually a worker.",
      from: "durable",
      to: everythingExcept("durable", "database", "metrics"),
    },
    {
      name: "analytics-reads-the-database-and-nothing-else",
      comment:
        "`analytics/` answers questions about stored data. Keeping it to the database means an " +
        "analytics query can be run from a script or a test without a Discord client, a tRPC " +
        "context or a report pipeline, which is the whole reason it is a separate slice.",
      from: "analytics",
      to: everythingExcept(
        "analytics",
        "database",
        "metrics",
        "utils",
        "configuration",
      ),
    },
    {
      name: "report-lake-does-not-depend-on-transports-or-readers",
      comment:
        "The lake is derived from raw matches and rebuildable without a Discord client or a web " +
        "server. `dares/`, `explore/`, `scout-client/` and `temporal/` are permitted for its " +
        "tests, which check that those writers and readers agree with the lake's columns.",
      from: "report-lake",
      to: everythingExcept(
        "report-lake",
        "configuration",
        "dares",
        "database",
        "durable",
        "explore",
        "league",
        "meta",
        "metrics",
        "report-store",
        "reports",
        "scout-client",
        "storage",
        "temporal",
      ),
    },
  ],
} satisfies ArchitectureDefinition;
