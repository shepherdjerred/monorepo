import { recommended } from "@shepherdjerred/oxlint-config";

export default recommended({
  accessibility: true,
  extraIgnores: [
    ".astro/**",
    "dist/**",
    "astro.config.ts",
    "oxlint.config.ts",
    "src/env.d.ts",
  ],
});
