import {
  SidebarGroup,
  SidebarItem,
  type AppSwitcherEntry,
} from "@shepherdjerred/console-ui";
import { CONSOLE_LINKS } from "@shepherdjerred/ops-model/tool-links.ts";
import { consoleRouterLink } from "@shepherdjerred/console-client";

import type { ResolvedNavGroup } from "./platform/module.ts";

export const NAV_LABEL = "Primary navigation";
export const SEARCH_LABEL = "Search and commands";

/** Every console, Hub first and marked current; each opens in this tab. */
export const SWITCHER_APPS: readonly AppSwitcherEntry[] = CONSOLE_LINKS.map(
  (link) => ({ label: link.label, url: link.url, group: link.group }),
);
export const CURRENT_APP = { label: "Hub", mark: "H" } as const;

const homeLink = consoleRouterLink({ exact: true });
const sectionLink = consoleRouterLink();

/**
 * One labelled list per group, drawn by the shared sidebar components, in the
 * sidebar and (with `close`) in the phone drawer. The group names are
 * paragraphs, not headings, so they stay out of the page's heading outline.
 * The router link marks the current page, or its detail page, with
 * `aria-current`; Home only when it is the page itself.
 */
export function NavGroups({
  groups,
  close,
}: {
  readonly groups: readonly ResolvedNavGroup[];
  readonly close?: (() => void) | undefined;
}): React.JSX.Element {
  return (
    <>
      {groups.map((group) => (
        <SidebarGroup key={group.label} label={group.label}>
          {group.items.map((item) => (
            <SidebarItem
              key={item.to}
              href={item.to}
              label={item.label}
              icon={item.icon}
              renderLink={(props) =>
                (props.href === "/" ? homeLink : sectionLink)({
                  ...props,
                  ...(close === undefined ? {} : { onClick: close }),
                })
              }
            />
          ))}
        </SidebarGroup>
      ))}
    </>
  );
}
