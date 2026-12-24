import { defineArchitecture } from "@shepherdjerred/architecture";

/**
 * No layer boundaries. The launcher is Rust; the TypeScript is its release
 * tooling, so the cruise starts at `scripts/`; `check-architecture` enforces
 * `no-circular`.
 */
export default defineArchitecture({ sourceRoot: "scripts" });
