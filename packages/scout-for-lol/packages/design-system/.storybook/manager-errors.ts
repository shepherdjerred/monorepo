import { initStaticBrowserErrors } from "@shepherdjerred/bugsink-config/browser";

declare const STORYBOOK_RELEASE: string;

initStaticBrowserErrors({
  dsn: "https://337945d2208840dca4a573be311a1bbb@logging.sjer.red/1",
  service: "scout-design-system-manager",
  hostname: location.hostname,
  allowedHosts: ["design.scout-for-lol.com"],
  production: true,
  release: STORYBOOK_RELEASE,
});
