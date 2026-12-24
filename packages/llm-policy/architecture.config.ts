import { defineArchitecture } from "@shepherdjerred/architecture";

/** Four flat modules: the shared rules, such as no import cycles, are enough. */
export default defineArchitecture({ boundaries: [] });
