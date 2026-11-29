import { GaugeIcon } from "lucide-react";

import type { ClientModule } from "#client/platform/module.ts";
import { BrimOverviewPage } from "./overview.tsx";
import { BrimPrioritiesPage } from "./priorities.tsx";
import { BrimRequestPage } from "./request.tsx";
import { BrimSessionPage, BrimSessionsPage } from "./sessions.tsx";
import { BrimUsagePage } from "./usage.tsx";

export const brimClientModule: ClientModule = {
  id: "brim",
  title: "Brim",
  icon: GaugeIcon,
  basePath: "/brim",
  routes: [
    { path: "", page: BrimOverviewPage },
    { path: "usage", page: BrimUsagePage },
    { path: "sessions", page: BrimSessionsPage },
    { path: "sessions/:sessionId", page: BrimSessionPage },
    { path: "sessions/:sessionId/requests/:captureId", page: BrimRequestPage },
    { path: "priorities", page: BrimPrioritiesPage },
  ],
  nav: [
    {
      group: "Ops",
      label: "Brim",
      title: "Brim",
      path: "",
      icon: GaugeIcon,
      keywords: ["quotas", "sessions", "usage", "requests", "Herdr", "billing"],
    },
  ],
};
