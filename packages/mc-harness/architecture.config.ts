import { defineArchitecture } from "@shepherdjerred/architecture";
import { everythingExcept } from "./architecture/layers.ts";

/**
 * `protocol/` owns standalone contracts and build-directory coordination used by the compiled toolkit binary.
 * Anything it pulls in ends up in that binary, so it must never reach the
 * daemon, providers or bridge client.
 */
export default defineArchitecture({
  boundaries: [
    {
      name: "protocol-is-standalone",
      comment:
        "`protocol/` is bundled into the compiled toolkit binary. Importing the daemon, a " +
        "provider or the bridge client from it would drag Docker and server code into every " +
        "toolkit invocation.",
      from: "protocol",
      to: [
        "daemon",
        "providers",
        "bridge",
        "sandbox",
        "build",
        "playtest",
        "live",
        "capture",
      ],
    },
    {
      name: "capture-is-a-daemon-client",
      comment:
        "Capture scenes use the journaled daemon API and never receive bridge credentials.",
      from: "capture",
      to: ["daemon", "providers", "bridge", "live"],
    },
    {
      name: "playtest-is-a-daemon-client",
      comment:
        "Playtests run in a child process and reach targets only through the daemon socket; " +
        "they must not import the daemon, providers or the bridge client (which holds tokens).",
      from: "playtest",
      to: ["daemon", "providers", "bridge", "live"],
    },
    {
      name: "box-is-protocol-geometry",
      comment:
        "Block-box arithmetic on protocol types, usable without a server.",
      from: "box",
      to: [
        "daemon",
        "providers",
        "bridge",
        "sandbox",
        "build",
        "playtest",
        "live",
        "capture",
      ],
    },
    {
      name: "pins-are-data",
      comment:
        "Pinned versions and digests. Reading a pin must not load anything.",
      from: "pins",
      to: [
        "protocol",
        "daemon",
        "providers",
        "bridge",
        "sandbox",
        "build",
        "playtest",
        "live",
        "capture",
      ],
    },
    {
      name: "files-read-below-the-daemon",
      comment:
        "Read-only access to a server data directory, used by the daemon and the live guard.",
      from: "files",
      to: ["daemon", "bridge", "build", "playtest", "live", "capture"],
    },
    {
      name: "target-does-not-depend-on-its-users",
      comment:
        "Describes a server the harness can act on. The daemon and the live service build on it.",
      from: "target",
      to: ["daemon", "providers", "build", "playtest", "live", "capture"],
    },
    {
      name: "bridge-is-a-wire-client",
      comment:
        "`bridge/` speaks the in-server plugin's protocol. Providers, sandboxes and the " +
        "live guard all build on it, so it can depend on none of them.",
      from: "bridge",
      to: everythingExcept("bridge", "protocol"),
    },
    {
      name: "build-is-a-daemon-client",
      comment:
        "Build directories are applied through the daemon socket. Like capture and " +
        "playtests, they must not import the daemon, providers or the bridge client " +
        "(which holds tokens).",
      from: "build",
      to: everythingExcept("build", "box", "pins", "protocol"),
    },
    {
      name: "daemon-serves-its-clients",
      comment:
        "The daemon composes the server side. Builds, captures and playtests are its " +
        "clients, so what it shares with them belongs in `protocol/`.",
      from: "daemon",
      to: everythingExcept(
        "daemon",
        "box",
        "bridge",
        "files",
        "live",
        "pins",
        "protocol",
        "providers",
        "sandbox",
        "target",
      ),
    },
    {
      name: "live-does-not-use-sandboxes",
      comment:
        "The guarded path to the production server. It takes no disposable sandbox " +
        "behaviour and nothing from the daemon that calls it or from the daemon's " +
        "clients.",
      from: "live",
      to: everythingExcept(
        "live",
        "box",
        "bridge",
        "files",
        "pins",
        "protocol",
        "providers",
        "target",
      ),
    },
    {
      name: "providers-run-sandboxes",
      comment:
        "Docker and Kubernetes run what `sandbox/` describes and reach it over the " +
        "bridge. The daemon chooses a provider, never the reverse.",
      from: "providers",
      to: everythingExcept(
        "providers",
        "bridge",
        "pins",
        "protocol",
        "sandbox",
      ),
    },
    {
      name: "sandbox-describes-a-disposable-server",
      comment:
        "Profiles, boot steps and records that every provider runs. Importing a provider " +
        "or the daemon would tie a sandbox to one place it can run.",
      from: "sandbox",
      to: everythingExcept("sandbox", "bridge", "pins", "protocol"),
    },
  ],
});
