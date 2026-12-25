import { defineArchitecture } from "@shepherdjerred/architecture";

export default defineArchitecture({
  boundaries: [
    {
      name: "domain-purity",
      comment:
        "Policy decisions have no storage, network, or filesystem effects.",
      from: "domain",
      to: [
        "automation",
        "application",
        "infrastructure",
        "integrations",
        "filesystem",
        "server",
        "client",
      ],
    },
    {
      name: "application-ports",
      comment:
        "Application services depend on ports, never concrete transports.",
      from: "application",
      to: [
        "automation",
        "infrastructure",
        "integrations",
        "filesystem",
        "server",
        "client",
      ],
    },
    {
      name: "browser-boundary",
      comment:
        "Browser code consumes public contracts, never privileged modules or the development fixture API.",
      from: "client",
      to: [
        "automation",
        "application",
        "infrastructure",
        "integrations",
        "filesystem",
        "server",
        "testing/fixture-api",
      ],
    },
    {
      name: "shared-contracts",
      comment:
        "Contracts are read by the browser, the server and Temporal, so they carry no privileged code.",
      from: "shared",
      to: [
        "automation",
        "application",
        "infrastructure",
        "integrations",
        "filesystem",
        "server",
        "client",
      ],
    },
  ],
});
