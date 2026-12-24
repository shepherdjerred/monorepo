import { defineArchitecture } from "@shepherdjerred/architecture";

// Baseline only: no runtime import cycles under src/. The homelab package's
// graph contains this workspace, so its check covers scripts/ here too.
export default defineArchitecture({});
