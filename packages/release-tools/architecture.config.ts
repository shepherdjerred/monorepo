import { defineArchitecture } from "@shepherdjerred/architecture";

/**
 * No layer boundaries. Sources live under `src/` so the cruise sees them;
 * `check-architecture` still enforces `no-circular`.
 */
export default defineArchitecture({});
