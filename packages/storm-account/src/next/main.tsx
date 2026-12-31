import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { reportCaughtBrowserError } from "@shepherdjerred/errors-config/browser";
import "./styles/palette.css";
import "@shepherdjerred/storm-theme/styles.css";
import "@shepherdjerred/storm-theme/site.css";
import "@shepherdjerred/storm-theme/react.css";
import "@shepherdjerred/storm-theme/browser";
import { startBrowserErrors } from "#account/web/browser-errors.ts";
import {
  requireElement,
  startAccountPage,
  takeResult,
} from "./frame/start-page.ts";
import { AccountSite } from "./site.tsx";
import "./styles/site.css";

startBrowserErrors();
startAccountPage();
const result = takeResult();

createRoot(requireElement("#root"), {
  onCaughtError: reportCaughtBrowserError,
}).render(
  <StrictMode>
    <AccountSite result={result} />
  </StrictMode>,
);
