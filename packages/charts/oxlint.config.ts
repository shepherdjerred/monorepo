import { recommended } from "@shepherdjerred/oxlint-config";

export default recommended({
  react: true,
  extraIgnores: ["dist/**", "target/**", "oxlint.config.ts"],
});
