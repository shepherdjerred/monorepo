import { defineArchitecture } from "@shepherdjerred/architecture";

export default defineArchitecture({
  boundaries: [
    {
      name: "domain-purity",
      comment: "Domain rules run without a transport or storage adapter.",
      from: "domain",
      to: ["application", "infrastructure", "server", "client"],
    },
    {
      name: "application-ports",
      comment: "Application ports do not import their implementations.",
      from: "application",
      to: ["infrastructure", "server", "client"],
    },
    {
      name: "adapter-independence",
      comment: "Storage adapters are reusable outside the HTTP server.",
      from: "infrastructure",
      to: ["server", "client"],
    },
    {
      name: "server-independence",
      comment: "The server cannot import browser runtime modules.",
      from: "server",
      to: ["client"],
    },
    {
      name: "browser-contract",
      comment: "Only server types cross into the browser bundle.",
      from: "client",
      to: ["server"],
    },
    {
      name: "shared-is-contract-only",
      comment:
        "Wire contracts stay usable from the browser and the server. The one server edge is shared/contract.ts, a type-only import of the tRPC router.",
      from: "shared",
      to: ["domain", "application", "infrastructure", "client"],
    },
  ],
  owners: [
    {
      name: "dev-is-an-entry-point",
      comment: "The development script. Importing it starts two processes.",
      module: "dev",
    },
    {
      name: "e2e-port-is-for-playwright",
      comment:
        "Port selection for the Playwright config. The server takes its port from configuration.",
      module: "e2e-port",
      tests: "exempt",
    },
    {
      name: "testing-is-for-tests",
      comment:
        "Test databases and in-memory adapters. Product code must not ship them.",
      module: "testing",
      tests: "exempt",
    },
  ],
});
