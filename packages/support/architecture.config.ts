import { defineArchitecture } from "@shepherdjerred/architecture";

export default defineArchitecture({
  boundaries: [
    {
      name: "store-is-independent",
      comment: "Case transactions run independently of the HTTP server and UI.",
      from: "store",
      to: ["client", "adapters", "server", "router", "index"],
    },
    {
      name: "code-drafts-use-checkout-only",
      comment:
        "Draft generation receives the operator's question and reads source code. Case data stays outside the model integration.",
      from: "code-drafts",
      to: [
        "access",
        "adapters",
        "client",
        "config",
        "db",
        "index",
        "ingress",
        "router",
        "server",
        "store",
      ],
    },
    {
      name: "server-does-not-import-bootstrap",
      comment:
        "Tests can construct a server without starting the production process.",
      from: "server",
      to: ["index"],
    },
    {
      name: "router-does-not-import-ui",
      comment: "The tRPC API is usable from non-browser clients.",
      from: "router",
      to: ["client", "index"],
    },
    {
      name: "client-does-not-run-the-service",
      comment: "Browser state depends on the public contract and tRPC types.",
      from: "client",
      to: ["store", "server", "db", "index"],
    },
    {
      name: "adapter-parsing-is-independent",
      comment:
        "External event and form adapters submit data through their input ports.",
      from: "adapters",
      to: ["store", "server", "router", "index"],
    },
    {
      name: "access-is-independent",
      comment: "Scope checks depend on identity and the case contract.",
      from: "access",
      to: ["store", "server", "router", "index"],
    },
    {
      name: "configuration-is-independent",
      comment:
        "Bootstrap configuration stays independent of case persistence and transport.",
      from: "config",
      to: ["store", "server", "router", "index"],
    },
    {
      name: "database-is-independent",
      comment:
        "The PostgreSQL adapter can be opened from fixtures or the service entry point.",
      from: "db",
      to: ["client", "server", "router", "index"],
    },
    {
      name: "ingress-is-independent",
      comment:
        "Ingress verification identifies the proxy before transport authorization.",
      from: "ingress",
      to: ["store", "server", "router", "index"],
    },
  ],
  owners: [
    {
      name: "tsmc-history-tool-is-entry-point",
      comment:
        "Offline operator entry point for reviewed Minecraft history imports.",
      module: "tsmc-history-tool",
    },
    {
      name: "index-is-entry-point",
      comment: "Process entry point for the Support server.",
      module: "index",
    },
  ],
});
