import { recommended } from "@shepherdjerred/oxlint-config";

export default recommended({
  react: true,
  rules: {
    "no-console": "off",
  },
  overrides: [
    {
      // Bun does not support passing a Blob for stdio[3] or closing a spawned
      // child's extra pipe fd, so /dev/fd/3 handoff requires node:fs writeSync/closeSync.
      files: ["src/lib/spawn-forwarding.ts", "src/lib/passthrough/temporal.ts"],
      rules: {
        "no-restricted-imports": "off",
      },
    },
  ],
});
