import { defineArchitecture } from "@shepherdjerred/architecture";

/**
 * No layer boundaries; `check-architecture` enforces `no-circular` across the
 * installed helpers, their tests and the Herdr mods as one graph. `lint.ts`
 * sits at the package root, which a source root cannot name, and the single
 * scripts under `dot_agents/` and `dot_local/` have nothing to form a cycle
 * with.
 */
export default defineArchitecture({
  sourceRoots: ["bin", "private_dot_config", "scripts"],
});
