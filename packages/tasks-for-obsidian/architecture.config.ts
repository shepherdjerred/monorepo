import { defineArchitecture } from "@shepherdjerred/architecture";

/**
 * No layer boundaries. The app is Swift; the TypeScript is its build tooling,
 * so the cruise starts at `scripts/`; `check-architecture` enforces
 * `no-circular`.
 */
export default defineArchitecture({ sourceRoot: "scripts" });
