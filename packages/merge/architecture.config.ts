import { defineArchitecture } from "@shepherdjerred/architecture";

type LayerSpec = readonly [
  name: string,
  from: string,
  forbiddenTargets: readonly string[],
  comment: string,
];

const MERGE_LAYER_SPECS: readonly LayerSpec[] = [
  [
    "domain-is-pure",
    "domain",
    ["infrastructure", "server", "client"],
    "Queue/train state machines, bisect/reassembly, refill transitions, repair-hint projection, and activity run projection stay pure without SQL, HTTP, or React imports.",
  ],
  [
    "infrastructure-is-transport-agnostic",
    "infrastructure",
    ["server", "client"],
    "PostgreSQL repositories, store coordination, coalescing, propagation, landing, metrics, timing, and activity queries stay below Hono and React.",
  ],
  [
    "server-does-not-depend-on-client",
    "server",
    ["client"],
    "Internal Hono routes never import browser console components.",
  ],
  [
    "hub-server-does-not-depend-on-client",
    "hub-server",
    ["client"],
    "The Hub server entry point serves API routes without importing browser console components.",
  ],
  [
    "client-is-browser-only",
    "client",
    ["domain", "infrastructure", "server"],
    "Browser queue and activity pages talk to /api/merge over HTTP using shared @shepherdjerred/ops-model contracts only, never backend domain, persistence, or server modules.",
  ],
  [
    "hub-client-is-browser-only",
    "hub-client",
    ["domain", "infrastructure", "server"],
    "The Hub client entry point only exports browser console UI and view helpers.",
  ],
  [
    "migrate-is-standalone",
    "migrate",
    ["domain", "infrastructure", "server", "client"],
    "Database migrations run from the init container without loading application, store, server, or UI modules.",
  ],
];

export default defineArchitecture({
  boundaries: MERGE_LAYER_SPECS.map(([name, from, to, comment]) => ({
    name,
    comment,
    from,
    to: [...to],
  })),
  owners: [
    {
      name: "hub-server-is-an-entry-point",
      comment:
        "Public Hub server entry point (./hub-server). Internal product code must not import it.",
      module: "hub-server",
      tests: "exempt",
    },
    {
      name: "hub-client-is-an-entry-point",
      comment:
        "Public Hub client entry point (./hub-client). Internal product code must not import it.",
      module: "hub-client",
    },
    {
      name: "migrate-is-an-entry-point",
      comment:
        "Public migration entry point (./migrate). Internal product code must not import it.",
      module: "migrate",
    },
  ],
});
