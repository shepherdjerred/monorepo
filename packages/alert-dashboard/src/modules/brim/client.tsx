import { GaugeIcon } from "lucide-react";

import type { ClientModule } from "#client/platform/module.ts";

export const brimClientModule: ClientModule = {
  id: "brim",
  title: "Brim",
  icon: GaugeIcon,
  basePath: "/brim",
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
