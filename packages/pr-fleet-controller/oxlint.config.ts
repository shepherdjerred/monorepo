import { recommended } from "@shepherdjerred/oxlint-config";

export default recommended({
  // The nested web workspace package lints itself with its own React config.
  extraIgnores: ["packages/**"],
  overrides: [
    {
      files: ["src/runtime/synchronous-file-sink.ts"],
      rules: {
        // Bun.FileSink may enter asynchronous backpressure. Audit events require
        // a synchronous write/fsync boundary so capture failure is atomic.
        "no-restricted-imports": "off",
      },
    },
  ],
});
