import { recommended } from "@shepherdjerred/oxlint-config";

export default recommended({
  react: true,
  accessibility: true,
  customRules: {
    reactRules: false,
  },
});
