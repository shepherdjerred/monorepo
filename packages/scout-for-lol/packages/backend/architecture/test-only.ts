import type { ArchitectureDefinition } from "@shepherdjerred/architecture/definition";

/**
 * Layers that only the tests of another layer import. That layer's own rule has
 * to allow them, so each is refused to product code here.
 */
const testOnlyLayers = [
  {
    from: "dares",
    to: ["temporal"],
    why: "One test posts a result through the notification workflow. Workflows call Dares, so product code must not call them back.",
  },
  {
    from: "explore-match",
    to: ["scout-client"],
    why: "One test builds a match from a client upload. A card reads lake rows, whatever their source.",
  },
  {
    from: "meta",
    to: ["league"],
    why: "The tests seed crawl records. The rollup itself reads the lake.",
  },
  {
    from: "report-lake",
    to: ["dares", "explore", "scout-client", "temporal"],
    why: "The tests check that these writers and readers agree with the lake's columns. The lake must rebuild without them.",
  },
  {
    from: "reports",
    to: ["explore"],
    why: "One test compares the two crawl scopes. Explore is built on the query engine here.",
  },
  {
    from: "scout-client",
    to: ["discord"],
    why: "One test uses the Scout command's fixtures. Receiving an upload needs no Discord client.",
  },
  {
    from: "support",
    to: ["trpc"],
    why: "One test signs in. Support must keep working without the web procedures.",
  },
  {
    from: "temporal",
    to: ["operations"],
    why: "One test runs an operator action end to end. Operator actions start workflows, not the reverse.",
  },
  {
    from: "trpc",
    to: ["durable"],
    why: "One test seeds a durable match. A procedure must not call the match pipeline's services.",
  },
];

export const testOnly = {
  boundaries: testOnlyLayers.map(({ from, to, why }) => ({
    name: `${from}-tests-only`,
    comment: why,
    from,
    to,
    tests: "exempt" as const,
  })),
} satisfies ArchitectureDefinition;
