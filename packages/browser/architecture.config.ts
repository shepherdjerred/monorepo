import { defineArchitecture } from "@shepherdjerred/architecture";

/**
 * `protocol/`, `contract/`, and `client/` are bundled into the compiled
 * `toolkit` binary and imported by Hub UI and service consumers. They must
 * never pull in `patchright-core`, `sharp`, `engine/`, `core/`, or `server/`.
 */
export default defineArchitecture({
  boundaries: [
    {
      name: "protocol-is-standalone",
      comment:
        "`protocol/` is bundled into the compiled toolkit binary and must stay dependency-free of engine/core/server.",
      from: "protocol",
      to: ["engine", "core", "server", "security"],
    },
    {
      name: "contract-is-standalone",
      comment:
        "`contract/` holds Zod wire schemas shared with Hub UI, toolkit, and service callers. " +
        "The one server edge is contract/trpc-contract.ts, a type-only import of the tRPC router (matching Golink, Hub, and Tracker).",
      from: "contract",
      to: ["engine", "core", "client"],
    },
    {
      name: "client-is-lightweight",
      comment:
        "`client/` talks over HTTP or AF_UNIX and must never import engine/core/server runtime code.",
      from: "client",
      to: ["engine", "core", "server"],
    },
  ],
  owners: [
    {
      name: "smoke-is-an-entry-point",
      comment: "The image smoke script. Importing it starts a server process.",
      module: "smoke",
    },
  ],
});
