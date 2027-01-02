import { recommended } from "@shepherdjerred/oxlint-config";

export default recommended({
  accessibility: true,
  extraIgnores: ["src/env.d.ts", "oxlint.config.ts"],
});
