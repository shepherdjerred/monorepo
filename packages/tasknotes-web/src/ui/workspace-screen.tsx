import type { Task } from "@shepherdjerred/facet-protocol";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefObject,
} from "react";
import type { WorkspaceData } from "#sync/sync.ts";
import type { CivilDay } from "#workspace/civil-day.ts";
import type { CommandHandler } from "#workspace/workspace-commands.ts";
import {
  activeLabels,
  activeProjects,
  inboxTasks,
  todayGroups,
  type Destination,
  type TaskGroup,
  type WorkspaceView,
} from "#workspace/workspace.ts";
import { Icon } from "./icons.tsx";
import {
  MobileTabBar,
  SearchForm,
  SearchLauncher,
  WorkspaceFooter,
} from "./sidebar-parts.tsx";
import { SidebarFrame, SidebarNav } from "./sidebar.tsx";
import { QuickAdd, TaskList } from "./task-list.tsx";
import { WeekStrip, WorkspaceTools } from "./workspace-controls.tsx";
import {
  useInspectorFocus,
  WorkspaceInspectorModal,
  WorkspaceListHeader,
} from "./workspace-screen-parts.tsx";

type WorkspaceScreenProps = {
  data: WorkspaceData;
  view: WorkspaceView;
  destination: Destination;
  activeScreen?:
    | "tasks"
    | "browse"
    | "search"
    | "settings"
    | "voice-notes"
    | "missing";
  search: string;
  timeZone: string;
  today: CivilDay;
  upcomingOffset: number;
  selected: Task | null;
  status: string | null;
  error: string | null;
  sidebarCollapsed?: boolean;
  sidebarWidth?: number;
  onToggleSidebar?: () => void;
  onResizeSidebar?: (width: number) => void;
  isBoardLayout?: boolean;
  canReorder?: boolean;
  onSearch: (value: string) => void;
  onDestination: (destination: Destination) => void;
  onUpcomingOffset: (offset: number) => void;
  onToggle: (task: Task) => void;
  onOpen: (task: Task) => void;
  onCloseInspector: () => void;
  onAdd: (title: string) => void;
  onCommand?: CommandHandler;
  onAskDelete?: (task: Task) => void;
  onRefresh: () => void;
  onSignOut: () => void;
  destinationHref?: (destination: Destination) => string;
  taskHref?: (task: Task) => string;
  browseActive?: boolean;
  browseHref?: string;
  onBrowse?: () => void;
  voiceNotesActive?: boolean;
  voiceNotesHref?: string;
  voiceNotesCount?: number;
  onVoiceNotes?: () => void;
  upcomingDay?: CivilDay;
  upcomingDayHref?: (day: CivilDay) => string;
  onUpcomingDay?: (day: CivilDay) => void;
  onOpenSearch?: () => void;
  onOpenSettings?: () => void;
  settingsHref?: string;
  onCapture?: () => void;
  canWrite?: boolean;
  capture?: ReactNode;
  inspector?: ReactNode;
  listBody?: ReactNode;
  listActions?: ReactNode;
  statusAction?: ReactNode;
  notice?: ReactNode;
  selectedKey?: string | null;
  showSync?: boolean;
  settingsAction?: ReactNode;
  extraNavigation?: ReactNode;
  screenTitle?: string;
  groupActions?: (group: TaskGroup) => ReactNode;
};

function focusCompose(): void {
  document.querySelector<HTMLInputElement>("#quick-add-field")?.focus();
}

type NavState = Parameters<typeof SidebarNav>[0];
type FooterState = Parameters<typeof WorkspaceFooter>[0];

function WorkspaceTaskList(props: {
  screen: WorkspaceScreenProps;
  canWrite: boolean;
  headingRef: RefObject<HTMLHeadingElement | null>;
}) {
  const { screen } = props;
  const hasInlineAdd = screen.onCommand !== undefined;
  return (
    <>
      <WeekStrip {...screen} />
      <TaskList
        view={screen.view}
        tasks={screen.data.tasks}
        data={screen.data}
        destination={screen.destination}
        projects={activeProjects(screen.data.projects)}
        labels={activeLabels(screen.data.labels)}
        selectedId={screen.selected?.id}
        canWrite={props.canWrite}
        canReorder={screen.canReorder}
        timeZone={screen.timeZone}
        today={screen.today}
        headingRef={props.headingRef}
        taskHref={screen.taskHref}
        groupActions={screen.groupActions}
        onToggle={screen.onToggle}
        onOpen={screen.onOpen}
        onCommand={screen.onCommand}
        onAskDelete={screen.onAskDelete}
      />
      {!hasInlineAdd && props.canWrite ? (
        <QuickAdd onAdd={screen.onAdd} onCapture={screen.onCapture} />
      ) : null}
    </>
  );
}

function WorkspacePanel(props: {
  screen: WorkspaceScreenProps;
  browseActive: boolean;
  canWrite: boolean;
  nav: NavState;
  footer: FooterState;
  listRef: RefObject<HTMLDivElement | null>;
  headingRef: RefObject<HTMLHeadingElement | null>;
  openBrowse: () => void;
}) {
  const { screen, browseActive, canWrite } = props;
  const showBrowseBack =
    !browseActive &&
    (screen.destination.kind !== "section" || screen.voiceNotesActive === true);
  return (
    <div
      className="list-panel"
      id="workspace-content"
      ref={props.listRef}
      tabIndex={-1}
    >
      <div
        className={`list-column${screen.isBoardLayout === true ? " is-board" : ""}`}
      >
        <WorkspaceTools
          showBrowse={showBrowseBack}
          browseHref={screen.browseHref}
          onBrowse={props.openBrowse}
          sidebarCollapsed={screen.sidebarCollapsed}
          onExpandSidebar={screen.onToggleSidebar}
          onRefresh={screen.onRefresh}
          showSync={screen.showSync ?? true}
          listActions={screen.listActions}
          settingsAction={screen.settingsAction}
        />
        <WorkspaceListHeader
          view={screen.view}
          destination={screen.destination}
          today={screen.today}
          browseActive={browseActive}
          screenTitle={screen.screenTitle}
          hasListBody={screen.listBody !== undefined}
          headingRef={props.headingRef}
        />
        {screen.screenTitle === "Search" ||
        screen.screenTitle === "Voice Notes" ? null : screen.onOpenSearch ===
          undefined ? (
          <SearchForm
            className="header-search"
            value={screen.search}
            onSearch={screen.onSearch}
          />
        ) : (
          <SearchLauncher
            className="header-search"
            onOpen={screen.onOpenSearch}
          />
        )}
        {screen.error === null ? null : (
          <p className="alert workspace-alert" role="alert">
            {screen.error}
          </p>
        )}
        {screen.notice}
        {screen.statusAction}
        {browseActive ? (
          <div className="browse-page">
            <SidebarNav {...props.nav} collectionsOnly />
            <WorkspaceFooter {...props.footer} />
          </div>
        ) : (
          (screen.listBody ?? (
            <WorkspaceTaskList
              screen={screen}
              canWrite={canWrite}
              headingRef={props.headingRef}
            />
          ))
        )}
      </div>
    </div>
  );
}

function beginSidebarResize(
  event: ReactPointerEvent<HTMLDivElement>,
  startWidth: number,
  onResize: ((width: number) => void) | undefined,
): void {
  if (onResize === undefined) return;
  event.preventDefault();
  const startX = event.clientX;
  const onMove = (moveEvent: PointerEvent) => {
    const next = Math.min(
      380,
      Math.max(200, Math.round(startWidth + moveEvent.clientX - startX)),
    );
    onResize(next);
  };
  const onUp = () => {
    globalThis.removeEventListener("pointermove", onMove);
    globalThis.removeEventListener("pointerup", onUp);
  };
  globalThis.addEventListener("pointermove", onMove);
  globalThis.addEventListener("pointerup", onUp);
}

function WorkspaceSidebar(props: {
  collapsed: boolean;
  sidebarWidth: number;
  nav: NavState;
  footer: FooterState;
  search: string;
  canWrite: boolean;
  onSearch: (value: string) => void;
  onOpenSearch: (() => void) | undefined;
  onToggleSidebar: (() => void) | undefined;
  onResizeSidebar: ((width: number) => void) | undefined;
  onCompose: () => void;
}) {
  if (props.collapsed) return null;
  return (
    <aside className="sidebar">
      <SidebarFrame
        {...props.nav}
        {...props.footer}
        search={props.search}
        canWrite={props.canWrite}
        onSearch={props.onSearch}
        onOpenSearch={props.onOpenSearch}
        onCollapseSidebar={props.onToggleSidebar}
        onCompose={props.onCompose}
      />
      {props.onResizeSidebar === undefined ? null : (
        <div
          className="sidebar-resize-handle"
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize sidebar"
          onPointerDown={(event) => {
            beginSidebarResize(
              event,
              props.sidebarWidth,
              props.onResizeSidebar,
            );
          }}
        />
      )}
    </aside>
  );
}

export function WorkspaceScreen(props: WorkspaceScreenProps) {
  const headingRef = useRef<HTMLHeadingElement>(null);
  const shellRef = useRef<HTMLDivElement>(null);
  const [localBrowse, setLocalBrowse] = useState(false);
  const browseActive = props.browseActive ?? localBrowse;
  const canWrite = props.canWrite ?? true;
  const activeId = props.selected?.id ?? null;
  const focusKey =
    props.selectedKey === undefined ? activeId : props.selectedKey;
  const onCapture = props.onCapture ?? focusCompose;
  const sidebarCollapsed = props.sidebarCollapsed ?? false;
  const sidebarWidth = props.sidebarWidth ?? 252;

  const inboxCount = useMemo(
    () => inboxTasks(props.data, "").length,
    [props.data],
  );
  const todayCount = useMemo(
    () =>
      todayGroups(props.data, "", props.today, props.timeZone).reduce(
        (sum, group) => sum + group.tasks.length,
        0,
      ),
    [props.data, props.today, props.timeZone],
  );
  const nav: NavState = {
    data: props.data,
    destination: props.destination,
    activeScreen: props.activeScreen ?? "tasks",
    today: props.today,
    destinationHref: props.destinationHref,
    extraNavigation: props.extraNavigation,
    voiceNotesActive: props.voiceNotesActive,
    voiceNotesHref: props.voiceNotesHref,
    voiceNotesCount: props.voiceNotesCount,
    onVoiceNotes:
      props.onVoiceNotes === undefined
        ? undefined
        : () => {
            setLocalBrowse(false);
            props.onVoiceNotes?.();
          },
    inboxCount,
    todayCount,
    onDestination: (destination: Destination) => {
      setLocalBrowse(false);
      props.onDestination(destination);
    },
  };
  const footer: FooterState = {
    status: props.status,
    error: props.error,
    settingsActive: props.activeScreen === "settings",
    settingsHref: props.settingsHref,
    onOpenSettings: props.onOpenSettings,
    onSignOut: props.onSignOut,
  };
  const visibleTaskIds = useMemo(
    () =>
      props.view.groups.flatMap((group) => group.tasks.map((task) => task.id)),
    [props.view.groups],
  );
  const { detailRef, listRef } = useInspectorFocus(
    focusKey,
    activeId,
    visibleTaskIds,
    headingRef,
  );
  const openBrowse =
    props.onBrowse ??
    (() => {
      setLocalBrowse(true);
    });

  useEffect(() => {
    shellRef.current?.style.setProperty(
      "--sidebar-width",
      `${sidebarWidth.toString()}px`,
    );
  }, [sidebarWidth]);

  const shellClass = [
    "shell",
    activeId === null ? "" : "has-inspector",
    sidebarCollapsed ? "sidebar-collapsed" : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div ref={shellRef} className={shellClass}>
      <a
        className="skip visually-hidden"
        href={activeId === null ? "#workspace-content" : "#task-detail"}
      >
        Skip to content
      </a>
      <p className="visually-hidden" role="status">
        {props.status ?? ""}
      </p>
      <WorkspaceSidebar
        collapsed={sidebarCollapsed}
        sidebarWidth={sidebarWidth}
        nav={nav}
        footer={footer}
        search={props.search}
        canWrite={canWrite}
        onSearch={props.onSearch}
        onOpenSearch={props.onOpenSearch}
        onToggleSidebar={props.onToggleSidebar}
        onResizeSidebar={props.onResizeSidebar}
        onCompose={onCapture}
      />
      <main className="workspace">
        <WorkspacePanel
          screen={props}
          browseActive={browseActive}
          canWrite={canWrite}
          nav={nav}
          footer={footer}
          listRef={listRef}
          headingRef={headingRef}
          openBrowse={openBrowse}
        />
        {props.selected === null ? null : (
          <WorkspaceInspectorModal
            error={props.error}
            notice={props.notice}
            inspector={props.inspector}
            onCloseInspector={props.onCloseInspector}
            detailRef={detailRef}
          />
        )}
      </main>
      {canWrite ? (
        <button
          type="button"
          className="capture"
          aria-label="Quick Add Task"
          onClick={onCapture}
        >
          <Icon name="plus" />
        </button>
      ) : null}
      <MobileTabBar
        {...nav}
        browseActive={browseActive}
        browseHref={props.browseHref}
        onBrowse={openBrowse}
      />
      {props.capture}
    </div>
  );
}
