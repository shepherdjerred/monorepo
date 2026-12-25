import { recommended } from "@shepherdjerred/oxlint-config";

export default recommended({
  overrides: [
    {
      // The start check must finish before the next import runs, so it cannot
      // await. Bun.file() has no synchronous read.
      files: ["src/lib/worker-environment/guard.ts"],
      rules: {
        "no-restricted-imports": "off",
      },
    },
  ],
});
