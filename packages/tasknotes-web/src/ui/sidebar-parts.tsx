import {
  useId,
  type CSSProperties,
  type MouseEvent,
  type ReactNode,
} from "react";
import { dayNumber, type CivilDay } from "#workspace/civil-day.ts";
import type { Destination } from "#workspace/workspace.ts";
import { Icon, TodayCalendarIcon } from "./icons.tsx";

export type SidebarNavigation = {
  destination: Destination;
  activeScreen?:
    | "tasks"
    | "browse"
    | "search"
    | "settings"
    | "voice-notes"
    | "missing";
  today: CivilDay;
  destinationHref?: ((destination: Destination) => string) | undefined;
  onDestination: (destination: Destination) => void;
  voiceNotesActive?: boolean | undefined;
  voiceNotesHref?: string | undefined;
  voiceNotesCount?: number | undefined;
  onVoiceNotes?: (() => void) | undefined;
};

export const PRIMARY_SECTIONS = [
  { section: "inbox", label: "Inbox", icon: "tray" },
  { section: "today", label: "Today", icon: "calendar" },
  { section: "upcoming", label: "Upcoming", icon: "calendar" },
] as const;

export function WorkspaceLink(props: {
  href?: string | undefined;
  className?: string | undefined;
  current?: boolean | undefined;
  style?: CSSProperties | undefined;
  taskId?: string | undefined;
  children: ReactNode;
  onActivate: () => void;
  onModifierClick?: ((event: MouseEvent) => boolean) | undefined;
}) {
  const attributes = {
    "aria-current": props.current === true ? ("page" as const) : undefined,
    "data-task-link": props.taskId,
    className: props.className,
    style: props.style,
  };
  if (props.href === undefined) {
    return (
      <button
        type="button"
        {...attributes}
        onClick={(event) => {
          if (
            (event.metaKey || event.ctrlKey || event.shiftKey) &&
            props.onModifierClick?.(event) === true
          ) {
            event.preventDefault();
            return;
          }
          props.onActivate();
        }}
      >
        {props.children}
      </button>
    );
  }
  return (
    <a
      href={props.href}
      {...attributes}
      onClick={(event) => {
        if (
          (event.metaKey || event.ctrlKey || event.shiftKey) &&
          props.onModifierClick?.(event) === true
        ) {
          event.preventDefault();
          return;
        }
        if (
          event.defaultPrevented ||
          event.button !== 0 ||
          event.altKey ||
          event.ctrlKey ||
          event.metaKey ||
          event.shiftKey
        )
          return;
        event.preventDefault();
        props.onActivate();
      }}
    >
      {props.children}
    </a>
  );
}

export function SearchForm(props: {
  className: string;
  value: string;
  onSearch: (value: string) => void;
}) {
  const id = useId();
  return (
    <form
      className={`search ${props.className}`}
      role="search"
      onSubmit={(event) => {
        event.preventDefault();
      }}
    >
      <label className="visually-hidden" htmlFor={id}>
        Search tasks
      </label>
      <Icon name="search" />
      <input
        id={id}
        name="q"
        type="search"
        placeholder="Search tasks"
        enterKeyHint="search"
        autoComplete="off"
        value={props.value}
        onChange={(event) => {
          props.onSearch(event.target.value);
        }}
      />
    </form>
  );
}

export function SearchLauncher(props: {
  className: string;
  active?: boolean | undefined;
  onOpen: () => void;
}) {
  return (
    <button
      className={`nav-button search-nav-button ${props.className}`}
      type="button"
      aria-current={props.active === true ? "page" : undefined}
      onClick={props.onOpen}
    >
      <span className="nav-icon">
        <Icon name="search" />
      </span>
      <span className="nav-name">Search</span>
    </button>
  );
}

export function WorkspaceFooter(props: {
  status: string | null;
  error: string | null;
  settingsActive?: boolean | undefined;
  settingsHref?: string | undefined;
  onOpenSettings?: (() => void) | undefined;
  onSignOut: () => void;
}) {
  return (
    <footer className="sidebar-footer">
      {props.onOpenSettings === undefined ? null : (
        <WorkspaceLink
          className="nav-button footer-settings-link"
          current={props.settingsActive === true}
          href={props.settingsHref}
          onActivate={props.onOpenSettings}
        >
          <span className="nav-icon">
            <Icon name="settings" />
          </span>
          <span className="nav-name">Settings</span>
        </WorkspaceLink>
      )}
      <div className="sidebar-footer-meta">
        {props.status === null ? null : (
          <div className="sync-status">
            <span
              className="sync-dot"
              data-state={props.error === null ? "ok" : "error"}
              aria-hidden="true"
            />
            <span>{props.status}</span>
          </div>
        )}
        <button type="button" className="text-button" onClick={props.onSignOut}>
          Sign out
        </button>
      </div>
    </footer>
  );
}

export function MobileTabBar(
  props: SidebarNavigation & {
    browseActive: boolean;
    browseHref?: string | undefined;
    onBrowse: () => void;
  },
) {
  const isTasksScreen = (props.activeScreen ?? "tasks") === "tasks";
  const current =
    isTasksScreen &&
    !props.browseActive &&
    props.voiceNotesActive !== true &&
    props.destination.kind === "section"
      ? props.destination.section
      : undefined;
  const todayDayNum = dayNumber(props.today);
  return (
    <nav className="tabbar" aria-label="Sections">
      {PRIMARY_SECTIONS.map((tab) => {
        const target = { kind: "section", section: tab.section } as const;
        return (
          <WorkspaceLink
            key={tab.section}
            current={current === tab.section}
            href={props.destinationHref?.(target)}
            onActivate={() => {
              props.onDestination(target);
            }}
          >
            {tab.section === "today" ? (
              <TodayCalendarIcon day={todayDayNum} />
            ) : (
              <Icon name={tab.icon} />
            )}
            <span>{tab.label}</span>
          </WorkspaceLink>
        );
      })}
      <WorkspaceLink
        current={
          props.browseActive ||
          (isTasksScreen &&
            (current === undefined ||
              current === "completed" ||
              current === "board"))
        }
        href={props.browseHref}
        onActivate={props.onBrowse}
      >
        <Icon name="grid" />
        <span>Browse</span>
      </WorkspaceLink>
    </nav>
  );
}
