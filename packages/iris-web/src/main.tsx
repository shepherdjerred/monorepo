import "@shepherdjerred/console-ui/styles/fonts.css";
import "uplot/dist/uPlot.min.css";
import "#src/styles/tokens.css";
import "#src/styles/shell.css";
import "#src/styles/content.css";
import "#src/styles/composer.css";
import "#src/styles/menus.css";
import "#src/styles/chat-extras.css";
import "#src/styles/chat-ux.css";
import "#src/styles/chat-composer-ux.css";
import "#src/styles/sidebar-voice.css";
import "#src/styles/first-party-links.css";
import "#src/styles/kvm-pip.css";
import "#src/styles/widgets.css";
import "#src/styles/widgets-viz.css";
import "#src/styles/workbench.css";
import "#src/styles/workbench-scratch.css";
import "#src/styles/surfaces.css";
import "#src/styles/mobile.css";
import "#src/styles/mobile-gestures.css";
import "#src/styles/mobile-polish.css";
import "#src/styles/motion.css";
import "#src/styles/controls-sheets.css";
import "#src/styles/approvals-rich.css";
import "#src/styles/interactive-chat.css";
import "#src/styles/research-mode.css";
import "#src/styles/motion-native.css";
import "#src/styles/pwa-native.css";
import "#src/styles/features/source-badge.css";
import "#src/styles/features/tags.css";
import "#src/styles/features/tool-inspector.css";
import "#src/styles/features/search-palette.css";
import "#src/styles/features/provider-budget.css";
import "#src/styles/features/streamer-mode.css";
import "#src/styles/features/heartbeat-live.css";
import "#src/styles/features/rich-diagrams.css";
import "#src/styles/features/rich-maps-tables.css";
import { QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { irisRouter } from "#src/app/router.tsx";
import { registerPwaShell } from "#src/sync/pwa-shell.ts";
import { attachQueryPersistence } from "#src/sync/query-persist.ts";
import {
  createIrisQueryClient,
  createIrisTRPCClient,
  TRPCProvider,
} from "#src/sync/trpc.ts";

const queryClient = createIrisQueryClient();
const trpcClient = createIrisTRPCClient();
attachQueryPersistence(queryClient);

const container = document.querySelector("#root");
if (container !== null) {
  createRoot(container).render(
    <StrictMode>
      <QueryClientProvider client={queryClient}>
        <TRPCProvider trpcClient={trpcClient} queryClient={queryClient}>
          <RouterProvider router={irisRouter} />
        </TRPCProvider>
      </QueryClientProvider>
    </StrictMode>,
  );
}
void registerPwaShell();
