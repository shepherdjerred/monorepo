import { defineArchitecture } from "@shepherdjerred/architecture";

/**
 * No layer boundaries. The cruise covers `recurrence/`, the hand-written
 * runtime code this package exports; `check-architecture` enforces
 * `no-circular` there. The code generators sit at the package root, which
 * `sourceRoot` cannot name.
 */
export default defineArchitecture({ sourceRoot: "recurrence" });
