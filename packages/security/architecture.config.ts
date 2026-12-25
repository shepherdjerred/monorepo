import { defineArchitecture } from "@shepherdjerred/architecture";

type LayerSpec = readonly [
  name: string,
  from: string,
  forbiddenTargets: readonly string[],
  comment: string,
];

const SECURITY_LAYER_SPECS: readonly LayerSpec[] = [
  [
    "shared-is-contract-only",
    "shared",
    ["domain", "infrastructure", "server", "client"],
    "Wire schemas, identifiers, and tRPC envelopes stay free of domain, persistence, HTTP, and browser imports.",
  ],
  [
    "domain-is-pure",
    "domain",
    ["infrastructure", "server", "client"],
    "Key derivation, coverage math, tile tones, and staleness matching are pure functions.",
  ],
  [
    "infrastructure-is-transport-agnostic",
    "infrastructure",
    ["server", "client"],
    "Prisma and in-memory repositories stay below tRPC and Hono.",
  ],
  [
    "server-does-not-depend-on-client",
    "server",
    ["client"],
    "The Hub server module never imports browser pages.",
  ],
  [
    "client-imports-contract-only",
    "client",
    ["domain", "infrastructure", "server"],
    "Hub's security pages are bundled into the browser and talk to /api/security over the wire, so they may import only the shared contract.",
  ],
];

export default defineArchitecture({
  boundaries: SECURITY_LAYER_SPECS.map(([name, from, to, comment]) => ({
    name,
    comment,
    from,
    to: [...to],
  })),
  owners: [
    {
      name: "router-is-a-public-entry",
      comment:
        "The public router entry for other workspaces. Code in this package imports the server layer directly.",
      module: "router",
    },
  ],
});
