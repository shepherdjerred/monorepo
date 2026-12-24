import { defineArchitecture } from "@shepherdjerred/architecture";

/**
 * No layer boundaries. The nested workspaces run their own check. The root's
 * TypeScript is its build scripts, so the cruise starts at `scripts/`;
 * `check-architecture` enforces `no-circular`.
 */
export default defineArchitecture({ sourceRoot: "scripts" });
