import { defineArchitecture } from "@shepherdjerred/architecture";
import { everythingExcept } from "./architecture/layers.ts";

/**
 * `protocol/`, `contract/`, and `client/` are bundled into the compiled
 * `toolkit` binary and imported by Hub UI and service consumers. They must
 * never pull in `patchright-core`, `sharp`, `engine/`, `core/`, or `server/`.
 */
export default defineArchitecture({
  boundaries: [
    {
      name: "config-is-standalone",
      comment:
        "`config` centralizes typed environment/bootstrap parsing and must stay dependency-free of engine/core/server/security/client.",
      from: "config",
      to: ["engine", "core", "server", "security", "client"],
    },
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
    {
      name: "core-is-the-session-manager",
      comment:
        "`core/` runs sessions and fleets on top of the engine, under the security " +
        "policy. The server and the client call it, so it must not know how it is " +
        "reached.",
      from: "core",
      to: everythingExcept(
        "config",
        "core",
        "contract",
        "engine",
        "protocol",
        "security",
      ),
    },
    {
      name: "engine-only-drives-the-browser",
      comment:
        "`engine/` is the Patchright and image adapter. It takes wire types from " +
        "`contract/` and knows nothing of sessions, policy or transports.",
      from: "engine",
      to: everythingExcept("config", "engine", "contract"),
    },
    {
      name: "security-only-judges",
      comment:
        "`security/` decides what a page, origin or action may do. A policy that could " +
        "reach the manager or a transport could be bypassed by what it guards.",
      from: "security",
      to: everythingExcept("security", "contract"),
    },
    {
      name: "server-exposes-the-manager",
      comment:
        "`server/` puts the manager on HTTP and the CLI entry points. It is the outer " +
        "layer, so it must not go back through `client/`, the caller's side of the same " +
        "wire.",
      from: "server",
      to: everythingExcept(
        "config",
        "server",
        "contract",
        "core",
        "engine",
        "protocol",
        "security",
      ),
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
