import {
  ButtonLink,
  ConsoleShell,
  SidebarGroup,
  SidebarItem,
  StatusDot,
  type AppSwitcherEntry,
} from "@shepherdjerred/console-ui";
import { CONSOLE_LINKS } from "@shepherdjerred/ops-model/tool-links.ts";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import {
  GitCommitHorizontalIcon,
  HistoryIcon,
  LayoutGridIcon,
  PackageIcon,
  RocketIcon,
  ShieldCheckIcon,
  WorkflowIcon,
  type LucideIcon,
} from "lucide-react";
import { useFeedStatus, type ChangeFeed } from "#client/change-feed.ts";
import { awaitsDecision } from "#client/model/view.ts";
import { queries } from "#client/queries.ts";
import { deliveryTheme } from "./theme.ts";

type NavDestination = {
  readonly to:
    | "/"
    | "/commits"
    | "/pipelines"
    | "/deployments"
    | "/approvals"
    | "/artifacts"
    | "/activity";
  readonly label: string;
  readonly exact: boolean;
  readonly icon: LucideIcon;
};

const NAV_GROUPS: readonly {
  readonly label: string;
  readonly items: readonly NavDestination[];
}[] = [
  {
    label: "Overview & source",
    items: [
      { to: "/", label: "Overview", exact: true, icon: LayoutGridIcon },
      {
        to: "/commits",
        label: "Commits",
        exact: false,
        icon: GitCommitHorizontalIcon,
      },
      {
        to: "/pipelines",
        label: "Pipelines",
        exact: false,
        icon: WorkflowIcon,
      },
    ],
  },
  {
    label: "Releases & audit",
    items: [
      {
        to: "/deployments",
        label: "Deployments",
        exact: false,
        icon: RocketIcon,
      },
      {
        to: "/approvals",
        label: "Approvals",
        exact: false,
        icon: ShieldCheckIcon,
      },
      { to: "/artifacts", label: "Artifacts", exact: false, icon: PackageIcon },
      { to: "/activity", label: "Activity", exact: false, icon: HistoryIcon },
    ],
  },
];

const SWITCHER_APPS: readonly AppSwitcherEntry[] = CONSOLE_LINKS.map(
  ({ label, url, group }) => ({ label, url, group }),
);
const CURRENT_APP = { label: "Delivery", mark: "D" } as const;

function approvalsAriaLabel(waitingCount: number): string {
  return `Approvals, ${String(waitingCount)} awaiting approval`;
}

/** The waiting count beside an approvals link; the link's name says it in words. */
function ApprovalCount({
  count,
  className,
}: {
  readonly count: number;
  readonly className: string;
}) {
  return (
    <span className={className} data-approval-count aria-hidden="true">
      {count}
    </span>
  );
}

function useWaitingApprovalsCount(): number {
  const approvals = useQuery(queries.approvals());
  return approvals.data?.filter((item) => awaitsDecision(item)).length ?? 0;
}

function FeedIndicator({ feed }: { readonly feed: ChangeFeed }) {
  const status = useFeedStatus(feed);
  const label = {
    connecting: "Connecting…",
    live: "Live",
    reconnecting: "Reconnecting…",
  }[status];
  return <StatusDot state={status} label={label} />;
}

function Identity() {
  const identity = useQuery(queries.identity());
  return (
    <p className="identity">
      {identity.data === undefined
        ? identity.error === null
          ? "Checking identity…"
          : "Authentication required"
        : identity.data.id}
    </p>
  );
}

function NavGroups({
  waitingCount,
  onNavigate,
}: {
  readonly waitingCount: number;
  readonly onNavigate?: (() => void) | undefined;
}) {
  return (
    <>
      {NAV_GROUPS.map((group) => (
        <SidebarGroup key={group.label} label={group.label}>
          {group.items.map((item) => {
            const showCount = item.to === "/approvals" && waitingCount > 0;
            const Icon = item.icon;
            return (
              <SidebarItem
                key={item.to}
                href={item.to}
                label={item.label}
                icon={item.icon}
                renderLink={({ className }) => (
                  <Link
                    to={item.to}
                    activeOptions={{ exact: item.exact, includeSearch: false }}
                    className={className}
                    onClick={onNavigate}
                    // Space separates visible words so the accessible name
                    // contains the visible text (WCAG 2.5.3).
                    aria-label={
                      showCount ? approvalsAriaLabel(waitingCount) : undefined
                    }
                  >
                    <Icon className="ui-nav-icon" aria-hidden="true" />
                    <span className="ui-nav-text">{item.label}</span>
                    {showCount && " "}
                    {showCount && (
                      <ApprovalCount
                        count={waitingCount}
                        className="ui-nav-count"
                      />
                    )}
                  </Link>
                )}
              />
            );
          })}
        </SidebarGroup>
      ))}
    </>
  );
}

function TopbarApprovalsLink({ count }: { readonly count: number }) {
  if (count <= 0) return null;
  return (
    <ButtonLink
      render={<Link to="/approvals" />}
      aria-label={approvalsAriaLabel(count)}
    >
      Approvals <ApprovalCount count={count} className="ui-count" />
    </ButtonLink>
  );
}

function createDeliveryNav(
  waitingCount: number,
): (close?: () => void) => React.JSX.Element {
  return (close) => (
    <NavGroups waitingCount={waitingCount} onNavigate={close} />
  );
}

/**
 * The console frame: sidebar above 900px, phone top bar and drawer below.
 * The phone bar carries the waiting-approvals link and the live-feed
 * indicator; the sidebar and the drawer's foot carry the indicator and the
 * viewer's identity.
 */
export function DeliveryShell({
  feed,
  children,
}: {
  readonly feed: ChangeFeed;
  readonly children: ReactNode;
}) {
  const waitingCount = useWaitingApprovalsCount();
  return (
    <ConsoleShell
      app={CURRENT_APP}
      apps={SWITCHER_APPS}
      navLabel="Main"
      theme={deliveryTheme}
      nav={createDeliveryNav(waitingCount)}
      topBarActions={
        <>
          <TopbarApprovalsLink count={waitingCount} />
          <FeedIndicator feed={feed} />
        </>
      }
      sidebarFooter={
        <div className="side-meta">
          <FeedIndicator feed={feed} />
          <Identity />
        </div>
      }
    >
      {children}
    </ConsoleShell>
  );
}
