import { recommended } from "@shepherdjerred/oxlint-config";

export default recommended({
  accessibility: true,
  extraIgnores: [".astro/**", "dist/**", "oxlint.config.ts", "src/env.d.ts"],
});
