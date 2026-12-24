import { defineArchitecture } from "@shepherdjerred/architecture";

/**
 * No layer boundaries; `check-architecture` enforces `no-circular` across the
 * script directories as one graph. The entry scripts beside this file sit at
 * the package root, which a source root cannot name.
 * `observability/local-stack` is a separate package.
 */
export default defineArchitecture({
  sourceRoots: [
    "checks",
    "ci",
    "generate",
    "lib",
    "misc",
    "onepassword",
    "release",
    "tools",
  ],
});
