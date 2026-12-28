import type { StorybookConfig } from "@storybook/react-vite";
import { env } from "node:process";

const config: StorybookConfig = {
  stories: ["../src/**/*.stories.tsx"],
  addons: ["@storybook/addon-docs", "@storybook/addon-a11y"],
  framework: {
    name: "@storybook/react-vite",
    options: { builder: { viteConfigPath: ".storybook/vite.config.ts" } },
  },
  // `project.json` holds only a build timestamp and telemetry metadata, and the
  // timestamp gives every rebuild of unchanged source a new archive digest.
  core: { disableTelemetry: true, disableProjectJson: true },
  managerHead: (head = "") =>
    env["SCOUT_STORYBOOK_COMPOSED"] === "true"
      ? `${head}<script defer src="/errors.js"></script>`
      : head,
  // Controls come from story args. Disable docgen so Storybook does not run a
  // separate parser pass that trails the TypeScript version here.
  features: { docgenServer: false },
  // Resolve the theme before first paint, exactly as index.html does for the
  // SPA. scoutAssetsPlugin serves this URL in dev and emits it on build.
  previewHead: (head = "") =>
    `${head}<script src="/assets/scout/brand/theme-bootstrap.js"></script>`,
};

export default config;
