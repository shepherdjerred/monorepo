import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { reportCaughtBrowserError } from "@shepherdjerred/bugsink-config/browser";
import "@shepherdjerred/storm-theme/styles.css";
import "@shepherdjerred/storm-theme/site.css";
import "@shepherdjerred/storm-theme/react.css";
import "@shepherdjerred/storm-theme/browser";
import {
  requireElement,
  startStormPage,
} from "@shepherdjerred/storm-stats/web/start-page.ts";
import { connectStaticChrome } from "./frame/static-chrome.ts";
import { createStatsRouter } from "./router.ts";
import { StatsSite } from "./site.tsx";
import "./styles/site.css";

startStormPage();

const router = createStatsRouter();
connectStaticChrome(router);

createRoot(requireElement("#root"), {
  onCaughtError: reportCaughtBrowserError,
}).render(
  <StrictMode>
    <StatsSite router={router} />
  </StrictMode>,
);
