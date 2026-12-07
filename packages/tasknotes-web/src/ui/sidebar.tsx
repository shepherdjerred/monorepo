import type { Filter, Label, Project } from "@shepherdjerred/facet-protocol";
import type { ReactNode } from "react";
import type { WorkspaceData } from "#sync/sync.ts";
import { dayNumber } from "#workspace/civil-day.ts";
import { swatchColor } from "#workspace/palette/swatches.ts";
import {
  activeFilters,
  activeLabels,
  activeProjects,
  projectDepth,
  type Destination,
} from "#workspace/workspace.ts";
import { FacetMark, Icon, TodayCalendarIcon, type IconName } from "./icons.tsx";
import {
  PRIMARY_SECTIONS,
  SearchForm,
  SearchLauncher,
  WorkspaceFooter,
  WorkspaceLink,
  type SidebarNavigation,
} from "./sidebar-parts.tsx";

function sameDestination(left: Destination, right: Destination): boolean {
  return left.kind === "section" || right.kind === "section"
    ? left.kind === "section" &&
        right.kind === "section" &&
        left.section === right.section
    : left.kind === right.kind && left.id === right.id;
}

function NavMark(props: {
  icon: IconName | undefined;
  swatch: string | undefined;
  todayDay?: string | undefined;
}) {
  if (props.todayDay !== undefined) {
    return (
      <span className="nav-icon nav-icon-today">
        <TodayCalendarIcon day={props.todayDay} />
      </span>
    );
  }
  if (props.icon !== undefined) {
    return (
      <span className="nav-icon" style={{ color: props.swatch }}>
        <Icon name={props.icon} />
      </span>
    );
  }
  return <span className="swatch" style={{ backgroundColor: props.swatch }} />;
}

function NavItem(
  props: SidebarNavigation & {
    target: Destination;
    label: string;
    count?: number | undefined;
    depth?: number | undefined;
    swatch?: string | undefined;
    icon?: IconName | undefined;
    todayDay?: string | undefined;
    suppressCurrent?: boolean | undefined;
  },
) {
  const isTasksScreen = (props.activeScreen ?? "tasks") === "tasks";
  const isCurrent =
    isTasksScreen &&
    props.voiceNotesActive !== true &&
    props.suppressCurrent !== true &&
    sameDestination(props.destination, props.target);

  return (
    <li>
      <WorkspaceLink
        className="nav-button"
        current={isCurrent}
        href={props.destinationHref?.(props.target)}
        style={
          props.depth === undefined || props.depth === 0
            ? undefined
            : {
                paddingInlineStart: `calc(0.75rem + ${props.depth.toString()} * 0.875rem)`,
              }
        }
        onActivate={() => {
          props.onDestination(props.target);
        }}
      >
        <NavMark
          icon={props.icon}
          swatch={props.swatch}
          todayDay={props.todayDay}
        />
        <span className="nav-name">{props.label}</span>
        {props.count === undefined || props.count < 1 ? null : (
          <span className="count">{props.count}</span>
        )}
      </WorkspaceLink>
    </li>
  );
}

export function SidebarFrame(
  props: SidebarNavigation & {
    data: WorkspaceData;
    inboxCount: number;
    todayCount: number;
    search: string;
    status: string | null;
    error: string | null;
    canWrite: boolean;
    onSearch: (value: string) => void;
    onOpenSearch?: (() => void) | undefined;
    onOpenSettings?: (() => void) | undefined;
    settingsHref?: string | undefined;
    onCollapseSidebar?: (() => void) | undefined;
    onCompose: () => void;
    onSignOut: () => void;
    extraNavigation?: ReactNode;
  },
) {
  return (
    <div className="sidebar-frame">
      <div className="sidebar-header">
        <div className="sidebar-brand">
          <FacetMark />
          <span>Facet</span>
        </div>
        {props.onCollapseSidebar === undefined ? null : (
          <button
            type="button"
            className="sidebar-collapse-btn"
            aria-label="Hide sidebar"
            title="Hide sidebar (M)"
            onClick={props.onCollapseSidebar}
          >
            <Icon name="panel-left" />
          </button>
        )}
      </div>

      <div className="sidebar-actions">
        {props.canWrite ? (
          <button
            type="button"
            className="add-task-light"
            onClick={props.onCompose}
          >
            <Icon name="plus-circle" />
            <span>Add task</span>
          </button>
        ) : null}
        {props.onOpenSearch === undefined ? (
          <SearchForm
            className="sidebar-search"
            value={props.search}
            onSearch={props.onSearch}
          />
        ) : (
          <SearchLauncher
            className="sidebar-search"
            active={props.activeScreen === "search"}
            onOpen={props.onOpenSearch}
          />
        )}
      </div>

      <SidebarNav {...props} />

      <WorkspaceFooter
        status={props.status}
        error={props.error}
        settingsActive={props.activeScreen === "settings"}
        settingsHref={props.settingsHref}
        onOpenSettings={props.onOpenSettings}
        onSignOut={props.onSignOut}
      />
    </div>
  );
}

export function SidebarNav(
  props: SidebarNavigation & {
    data: WorkspaceData;
    inboxCount: number;
    todayCount: number;
    collectionsOnly?: boolean;
    extraNavigation?: ReactNode;
  },
) {
  const projects = activeProjects(props.data.projects).filter(
    (project) => !project.is_inbox,
  );
  const labels = activeLabels(props.data.labels);
  const filters = activeFilters(props.data.filters);
  const favoriteProjects = projects.filter((project) => project.is_favorite);
  const favoriteLabels = labels.filter((label) => label.is_favorite);
  const favoriteFilters = filters.filter((filter) => filter.is_favorite);
  const favoritedProjectIds = new Set(favoriteProjects.map((p) => p.id));
  const favoritedLabelIds = new Set(favoriteLabels.map((l) => l.id));
  const favoritedFilterIds = new Set(favoriteFilters.map((f) => f.id));

  const projectCounts = new Map<string, number>();
  for (const task of props.data.tasks) {
    if (!task.is_deleted && !task.completed && (task.parent_id ?? "") === "") {
      projectCounts.set(
        task.project_id,
        (projectCounts.get(task.project_id) ?? 0) + 1,
      );
    }
  }
  const todayDayNum = dayNumber(props.today);

  const projectItem = (project: Project, inFavorites: boolean) => (
    <NavItem
      key={`${inFavorites ? "fav-" : ""}${project.id}`}
      {...props}
      target={{ kind: "project", id: project.id }}
      label={project.name}
      count={projectCounts.get(project.id)}
      depth={inFavorites ? 0 : projectDepth(props.data.projects, project)}
      icon="hash"
      swatch={swatchColor(project.color)}
      suppressCurrent={!inFavorites && favoritedProjectIds.has(project.id)}
    />
  );
  const labelItem = (label: Label, inFavorites: boolean) => (
    <NavItem
      key={`${inFavorites ? "fav-" : ""}${label.id}`}
      {...props}
      target={{ kind: "label", id: label.id }}
      label={label.name}
      icon="tag"
      swatch={swatchColor(label.color)}
      suppressCurrent={!inFavorites && favoritedLabelIds.has(label.id)}
    />
  );
  const filterItem = (filter: Filter, inFavorites: boolean) => (
    <NavItem
      key={`${inFavorites ? "fav-" : ""}${filter.id}`}
      {...props}
      target={{ kind: "filter", id: filter.id }}
      label={filter.name}
      icon="filter"
      swatch={swatchColor(filter.color)}
      suppressCurrent={!inFavorites && favoritedFilterIds.has(filter.id)}
    />
  );

  const voiceNotesItem =
    props.onVoiceNotes === undefined ? null : (
      <li>
        <WorkspaceLink
          className="nav-button"
          current={props.voiceNotesActive === true}
          href={props.voiceNotesHref}
          onActivate={props.onVoiceNotes}
        >
          <NavMark icon="waveform" swatch={undefined} />
          <span className="nav-name">Voice Notes</span>
          {props.voiceNotesCount === undefined ||
          props.voiceNotesCount < 1 ? null : (
            <span className="count">{props.voiceNotesCount}</span>
          )}
        </WorkspaceLink>
      </li>
    );

  return (
    <nav
      className="sidebar-nav"
      aria-label={props.collectionsOnly === true ? "Collections" : "Workspace"}
    >
      {props.collectionsOnly === true ? (
        voiceNotesItem === null ? null : (
          <ul className="nav-group">{voiceNotesItem}</ul>
        )
      ) : (
        <ul className="nav-group nav-primary">
          {PRIMARY_SECTIONS.map((tab) => (
            <NavItem
              key={tab.section}
              {...props}
              label={tab.label}
              icon={tab.icon}
              todayDay={tab.section === "today" ? todayDayNum : undefined}
              target={{ kind: "section", section: tab.section }}
              count={
                tab.section === "inbox"
                  ? props.inboxCount
                  : tab.section === "today"
                    ? props.todayCount
                    : undefined
              }
            />
          ))}
          {voiceNotesItem}
        </ul>
      )}

      {favoriteProjects.length +
        favoriteLabels.length +
        favoriteFilters.length ===
      0 ? null : (
        <div className="nav-collection">
          <p className="nav-label">Favorites</p>
          <ul className="nav-group">
            {favoriteProjects.map((project) => projectItem(project, true))}
            {favoriteLabels.map((label) => labelItem(label, true))}
            {favoriteFilters.map((filter) => filterItem(filter, true))}
          </ul>
        </div>
      )}

      {projects.length === 0 ? null : (
        <div className="nav-collection">
          <p className="nav-label">My Projects</p>
          <ul className="nav-group">
            {projects.map((project) => projectItem(project, false))}
          </ul>
        </div>
      )}

      {labels.length === 0 ? null : (
        <div className="nav-collection">
          <p className="nav-label">Labels</p>
          <ul className="nav-group">
            {labels.map((label) => labelItem(label, false))}
          </ul>
        </div>
      )}

      {filters.length === 0 ? null : (
        <div className="nav-collection">
          <p className="nav-label">Filters</p>
          <ul className="nav-group">
            {filters.map((filter) => filterItem(filter, false))}
          </ul>
        </div>
      )}

      <ul className="nav-group nav-completed">
        <NavItem
          {...props}
          target={{ kind: "section", section: "board" }}
          icon="board"
          label="Priority Board"
        />
        <NavItem
          {...props}
          target={{ kind: "section", section: "completed" }}
          icon="check"
          label="Completed"
        />
      </ul>
      {props.extraNavigation}
    </nav>
  );
}
