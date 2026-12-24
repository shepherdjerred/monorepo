import { defineArchitecture } from "@shepherdjerred/architecture";

/**
 * No layer boundaries. The game code lives in the nested workspaces, which run
 * their own check. The root's only first-party TypeScript is the wire test, so
 * the cruise starts at `runtimes/`; `check-architecture` enforces
 * `no-circular`.
 */
export default defineArchitecture({ sourceRoot: "runtimes" });
