import { defineArchitecture } from "@shepherdjerred/architecture";

/**
 * No layer boundaries. The package's TypeScript is its build script, so the
 * cruise starts at `scripts/`; `check-architecture` enforces `no-circular`.
 */
export default defineArchitecture({ sourceRoot: "scripts" });
