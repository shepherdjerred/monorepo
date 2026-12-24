import { defineArchitecture } from "@shepherdjerred/architecture";

/**
 * No layer boundaries. The server is Rust under `src/`; the TypeScript is the
 * web client, so the cruise starts at `client/`; `check-architecture` enforces
 * `no-circular`.
 */
export default defineArchitecture({ sourceRoot: "client" });
