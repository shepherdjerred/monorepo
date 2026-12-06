import { recommended } from "@shepherdjerred/oxlint-config";

export default recommended({
  extraIgnores: ["generated/**", "cdktf.out/**", "oxlint.config.ts"],
  rules: {
    "no-console": "off",
  },
});
