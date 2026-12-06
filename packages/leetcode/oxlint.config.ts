import { recommended } from "@shepherdjerred/oxlint-config";

export default recommended({
  // CLI scripts: printing to stdout is the interface.
  rules: {
    "no-console": "off",
  },
});
