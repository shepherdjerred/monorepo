import { defineArchitecture } from "@shepherdjerred/architecture";

type LayerSpec = readonly [
  name: string,
  from: string,
  forbiddenTargets: readonly string[],
  comment: string,
];

const AGENTS_LAYER_SPECS: readonly LayerSpec[] = [
  [
    "shared-is-contract-only",
    "shared",
    ["domain", "infrastructure", "server", "client"],
    "Wire contracts and schemas stay pure and free of domain, persistence, HTTP, and browser imports.",
  ],
  [
    "domain-is-pure",
    "domain",
    ["infrastructure", "server", "client"],
    "Snapshot diffing, target parsing, staleness, and Brim priority/quota rules depend only on shared contracts.",
  ],
  [
    "infrastructure-is-transport-agnostic",
    "infrastructure",
    ["server", "client"],
    "Prisma, in-memory repositories, and Brim/S3 archive readers stay below Hono and tRPC.",
  ],
  [
    "server-does-not-depend-on-client",
    "server",
    ["client"],
    "Server modules never import React or browser client code.",
  ],
  [
    "client-imports-contract-only",
    "client",
    ["domain", "infrastructure", "server"],
    "Client code is bundled for the browser and communicates over tRPC; it imports only shared contracts.",
  ],
];

export default defineArchitecture({
  boundaries: AGENTS_LAYER_SPECS.map(([name, from, to, comment]) => ({
    name,
    comment,
    from,
    to: [...to],
  })),
});
