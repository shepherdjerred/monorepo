import {
  defaultIgnorePatterns,
  recommended,
} from "@shepherdjerred/oxlint-config";

export default recommended({
  // The shared config ignores **/build/** (build output); src/build is the
  // build-pipeline source and must be linted.
  ignores: [
    ...defaultIgnorePatterns.filter(
      (pattern: string) => pattern !== "**/build/**/*",
    ),
    "build/**/*",
  ],
});
