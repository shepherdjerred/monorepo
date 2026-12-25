import type { AppSwitcherEntry } from "@shepherdjerred/console-ui";
import { useSwitcherConsoles } from "@shepherdjerred/console-ui/components/shell/hidden-consoles.ts";
import {
  CONSOLE_LINKS,
  PLATFORM_SURFACES,
} from "@shepherdjerred/ops-model/tool-links.ts";

/** The workspace button and the console links the shell bar and the floating nav share. */
export const CURRENT_APP = { label: "Artifacts", mark: "A" } as const;

export const SWITCHER_APPS: readonly AppSwitcherEntry[] = [
  { label: "Artifacts", url: "/", group: "Apps" },
  ...CONSOLE_LINKS.filter((link) => link.label !== "Artifacts").map((link) => ({
    label: link.label,
    url: link.url,
    group: link.group,
  })),
];

/** `SWITCHER_APPS` without the consoles Hub hides, for the floating nav's menu. */
export function useSwitcherApps(): readonly AppSwitcherEntry[] {
  const listed = new Set(
    useSwitcherConsoles(PLATFORM_SURFACES).map(({ host }) => host),
  );
  const hidden = new Set(
    PLATFORM_SURFACES.operatorConsoles
      .map(({ host }) => host)
      .filter((host) => !listed.has(host)),
  );
  return SWITCHER_APPS.filter(({ url }) => !hidden.has(url));
}
