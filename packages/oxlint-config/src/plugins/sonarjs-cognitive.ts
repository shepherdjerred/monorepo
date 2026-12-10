import { createRequire } from "node:module";
import path from "node:path";

const localRequire = createRequire(import.meta.url);
const sonarjsPkgDir = path.dirname(
  localRequire.resolve("eslint-plugin-sonarjs/package.json"),
);
const s3776Module: unknown = localRequire(
  path.join(sonarjsPkgDir, "cjs", "S3776", "index.js"),
);
if (
  typeof s3776Module !== "object" ||
  s3776Module === null ||
  !("rule" in s3776Module)
) {
  throw new Error(
    "eslint-plugin-sonarjs/cjs/S3776/index.js did not export a rule",
  );
}

/**
 * Lightweight shim loading only `sonarjs/cognitive-complexity` (S3776) instead
 * of all ~300 rules in `eslint-plugin-sonarjs`, saving ~1.4s startup per run.
 */
const sonarjsCognitivePlugin = {
  meta: {
    name: "sonarjs",
  },
  rules: {
    "cognitive-complexity": s3776Module.rule,
  },
};

export default sonarjsCognitivePlugin;
