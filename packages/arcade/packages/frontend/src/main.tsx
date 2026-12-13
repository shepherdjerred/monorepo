import "./style.css";
import "./game-room.css";
import { createRoot } from "react-dom/client";
import {
  initStaticBrowserErrors,
  reportCaughtBrowserError,
} from "@shepherdjerred/bugsink-config/browser";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { App } from "./app.tsx";
import { GameErrorBoundary } from "./ui/error-boundary.tsx";

initStaticBrowserErrors({
  dsn: "https://af3c39a8bec2453f95cd7d6d76b62ad1@logging.sjer.red/44",
  service: "arcade",
  hostname: location.hostname,
  allowedHosts: ["arcade.sjer.red"],
  production: import.meta.env.PROD,
  release: import.meta.env["VITE_RELEASE"],
});
const root = document.querySelector("#root");
if (root === null) throw new Error("Arcade root element is missing");
const queryClient = new QueryClient();
createRoot(root, { onCaughtError: reportCaughtBrowserError }).render(
  <QueryClientProvider client={queryClient}>
    <GameErrorBoundary>
      <App />
    </GameErrorBoundary>
  </QueryClientProvider>,
);
