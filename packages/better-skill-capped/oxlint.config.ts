import { createRequire } from "node:module";
import { recommended } from "@shepherdjerred/oxlint-config";

const localRequire = createRequire(import.meta.url);

export default recommended({
  react: true,
  extraIgnores: ["dist/**", "oxlint.config.ts"],
  jsPlugins: [
    {
      name: "@tanstack/query",
      specifier: localRequire.resolve("@tanstack/eslint-plugin-query"),
    },
  ],
  rules: {
    "@tanstack/query/exhaustive-deps": "error",
    "@tanstack/query/no-rest-destructuring": "error",
    "@tanstack/query/stable-query-client": "error",
    "@tanstack/query/no-unstable-deps": "error",
    "@tanstack/query/infinite-query-property-order": "error",
    "@tanstack/query/no-void-query-fn": "error",
    "@tanstack/query/mutation-property-order": "error",
  },
});
