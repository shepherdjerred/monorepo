import { defineArchitecture } from "@shepherdjerred/architecture";

// Baseline only: no runtime import cycles. src/ holds the nested cdk8s and
// helm-types workspaces, so this graph also reports a cycle that runs between
// them and this package, which their own checks cannot see.
export default defineArchitecture({ sourceRoots: ["scripts", "src"] });
