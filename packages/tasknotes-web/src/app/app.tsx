import type { Task } from "@shepherdjerred/facet-protocol";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { Link } from "react-router";
import { workspaceEngine } from "#sync/workspace-engine.ts";
import { ConnectScreen } from "#ui/connect-screen.tsx";
import type { TaskQuickModal } from "#ui/quick-action-popovers.tsx";
import { WorkspaceScreen } from "#ui/workspace-screen.tsx";
import { today } from "#workspace/civil-day.ts";
import { OrganizationTools } from "#workspace/organization.tsx";
import { workspaceView } from "#workspace/workspace-view.ts";
import {
  defaultProjectPreferences,
  inactiveProjectIds,
  type Destination,
} from "#workspace/workspace.ts";
import {
  adjacentTasks,
  canReorderRoute,
  findSelectedTask,
  isBoardRoute,
  SCREEN_HEADINGS,
  statusText,
} from "./app-helpers.ts";
import { useDraftGuard, useWorkspaceKeys } from "./navigation-effects.ts";
import { usePreferences, useProjectPreferences } from "./preferences.ts";
import {
  changeQuery,
  destinationPath,
  upcomingPath,
  upcomingWeekOffset,
} from "./routes.ts";
import { TaskEditorLoader } from "./task-editor-loader.tsx";
import { reportAction } from "./ui-action.ts";
import { useCapture } from "./workspace-capture.tsx";
import { stableTaskKey, useWorkspaceLocation } from "./workspace-location.ts";
import { useWorkspaceMutations } from "./workspace-mutations.ts";
import { voiceNotesBadgeCount } from "#workspace/voice-notes/voice-notes-model.ts";
import { WorkspaceOverlays } from "./workspace-overlays.tsx";
import {
  createTaskGroupActions,
  UpdateBanner,
  workspaceBody,
} from "./workspace-parts.tsx";

export function App() {
  const snapshot = useSyncExternalStore(
    workspaceEngine.subscribe,
    workspaceEngine.getSnapshot,
  );
  const [preferences, onPreferences] = usePreferences();
  const [setupError, setSetupError] = useState<string | null>(null);

  useEffect(() => {
    void workspaceEngine.initialize();
  }, []);

  if (snapshot.phase === "setup") {
    return (
      <>
        <UpdateBanner />
        <ConnectScreen
          initialOrigin=""
          initialToken=""
          initialRemember={false}
          error={snapshot.error ?? setupError}
          busy={snapshot.syncStatus === "syncing"}
          onSubmit={(session) => {
            setSetupError(null);
            void reportAction(
              () => workspaceEngine.connect(session),
              setSetupError,
            );
          }}
          onContinueLocally={() => {
            setSetupError(null);
            void reportAction(
              () => workspaceEngine.startLocal(),
              setSetupError,
            );
          }}
        />
      </>
    );
  }
  const workspace =
    snapshot.phase === "loading"
      ? Loaded.loading()
      : snapshot.syncStatus === "error" && snapshot.error !== null
        ? Loaded.degraded(snapshot, [{ path: [], error: snapshot.error }])
        : snapshot.syncStatus === "syncing"
          ? Loaded.refreshing(snapshot)
          : Loaded.done(snapshot);
  return (
    <>
      <UpdateBanner />
      <LoadingBlock
        values={{ workspace }}
        delayMs={0}
        minDurationMs={0}
        fallback={
          <main className="gate" aria-busy="true">
            <p>Opening Facet…</p>
          </main>
        }
      >
        {({ workspace: opened }) => (
          <Workspace
            key={opened.profile?.key ?? "workspace"}
            snapshot={opened}
            preferences={preferences}
            onPreferences={onPreferences}
          />
        )}
      </LoadingBlock>
    </>
  );
}

type WorkspaceProps = {
  snapshot: ReturnType<typeof workspaceEngine.getSnapshot>;
  preferences: ReturnType<typeof usePreferences>[0];
  onPreferences: ReturnType<typeof usePreferences>[1];
};

function Workspace(props: WorkspaceProps) {
  const { snapshot, preferences, onPreferences } = props;
  const { data, canWrite } = snapshot;
  const [dirty, setDirty] = useState(false);
  const [taskToDelete, setTaskToDelete] = useState<Task | null>(null);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [quickModal, setQuickModal] = useState<TaskQuickModal>(null);
  const blocker = useDraftGuard(dirty);
  const navigation = useWorkspaceLocation(snapshot.tempIdMapping, dirty);
  const {
    route,
    taskId,
    go,
    changeSearch,
    showSearch,
    taskHref,
    openTask,
    closeTask,
  } = navigation;
  const { destination } = route;
  const mutations = useWorkspaceMutations(data.tasks, preferences.sound);
  const timeZone = useMemo(
    () => new Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
    [],
  );
  const currentDay = today(timeZone);
  const upcomingOffset = upcomingWeekOffset(currentDay, route.upcomingDay);
  const projectId = destination.kind === "project" ? destination.id : null;
  const projectDisplay = useProjectPreferences(
    snapshot.profile?.key ?? "local",
    projectId,
  );
  const projectPreferences =
    projectDisplay.preferences ?? defaultProjectPreferences;
  const inactiveProjects = useMemo(
    () => inactiveProjectIds(data.projects),
    [data.projects],
  );
  const activeView = useMemo(
    () =>
      workspaceView({
        data,
        destination,
        search: "",
        today: currentDay,
        timeZone,
        upcomingOffset,
        projectPreferences,
      }),
    [
      data,
      destination,
      currentDay,
      timeZone,
      upcomingOffset,
      projectPreferences,
    ],
  );
  const view =
    route.screen === "tasks"
      ? activeView
      : { title: SCREEN_HEADINGS[route.screen], groups: [], week: [] };
  const visibleTasks = useMemo(
    () => view.groups.flatMap((group) => group.tasks),
    [view.groups],
  );
  const selected = useMemo(
    () => findSelectedTask(data.tasks, taskId, inactiveProjects),
    [data.tasks, inactiveProjects, taskId],
  );
  const { prevTask, nextTask } = adjacentTasks(visibleTasks, selected);
  const editorKey =
    selected === null
      ? null
      : stableTaskKey(selected.id, snapshot.tempIdMapping);

  const { openCapture, captureDialog } = useCapture({
    data,
    destination,
    today: currentDay,
    timeZone,
    selectedDay: route.upcomingDay,
    canWrite,
    onCommand: mutations.onCommand,
  });

  function toggleSidebar(): void {
    onPreferences({
      ...preferences,
      sidebarCollapsed: !preferences.sidebarCollapsed,
    });
  }

  function navigateDestination(next: Destination): void {
    go(destinationPath(next));
  }

  useWorkspaceKeys({
    canWrite,
    tasks: data.tasks,
    selectedTask: selected,
    search: showSearch,
    closeTask,
    openTask,
    openCapture: () => {
      openCapture();
    },
    toggleSidebar,
    openPalette: () => {
      setPaletteOpen(true);
    },
    openShortcuts: () => {
      setShortcutsOpen(true);
    },
    onDestination: navigateDestination,
    onSetPriority: (task, priority) => {
      void mutations.onCommand({
        type: "TaskUpdate",
        args: { id: task.id, priority },
      });
    },
    onTaskQuickModal: (kind, task) => {
      setQuickModal({ kind, task });
    },
  });

  useEffect(() => {
    document.title = `${selected?.title ?? view.title} · Facet`;
  }, [selected?.title, view.title]);

  const listActions =
    route.screen === "tasks" || route.screen === "browse" ? (
      <OrganizationTools
        data={data}
        destination={destination}
        onCommand={mutations.onCommand}
        today={currentDay}
        timeZone={timeZone}
        canWrite={canWrite}
        {...(projectId === null ? {} : { preferences: projectPreferences })}
        onPreferences={projectDisplay.save}
        onOpenGlobalBoard={() => {
          go("/board");
        }}
      />
    ) : null;

  const listBody = workspaceBody({
    ...props,
    navigation,
    projectId,
    projectPreferences,
    today: currentDay,
    timeZone,
    mutations: { onCommand: mutations.onCommand, toggle: mutations.toggle },
    onAskDelete: setTaskToDelete,
  });

  const inspector =
    selected === null ? null : (
      <TaskEditorLoader
        key={editorKey}
        task={selected}
        data={data}
        today={currentDay}
        timeZone={timeZone}
        onCommand={mutations.onCommand}
        canWrite={canWrite}
        tempIdMapping={snapshot.tempIdMapping}
        onDirtyChange={setDirty}
        onClose={closeTask}
        onToggle={() => {
          mutations.toggle(selected);
        }}
        onOpenTask={openTask}
        prevTask={prevTask}
        nextTask={nextTask}
      />
    );

  const errorNotice =
    mutations.mutationError === null ? null : (
      <div className="alert workspace-alert workspace-alert-bar" role="alert">
        <span>{mutations.mutationError}</span>
        <button
          type="button"
          className="text-button"
          onClick={mutations.dismissError}
        >
          Dismiss
        </button>
      </div>
    );

  return (
    <>
      <WorkspaceScreen
        data={data}
        view={view}
        destination={destination}
        activeScreen={route.screen}
        today={currentDay}
        timeZone={timeZone}
        upcomingOffset={upcomingOffset}
        selected={selected}
        selectedKey={editorKey}
        search={route.query}
        status={statusText(snapshot)}
        error={snapshot.error}
        notice={errorNotice}
        canWrite={canWrite}
        canReorder={canReorderRoute(route, projectId, projectPreferences)}
        isBoardLayout={isBoardRoute(route, projectId, projectPreferences)}
        sidebarCollapsed={preferences.sidebarCollapsed}
        sidebarWidth={preferences.sidebarWidth}
        onToggleSidebar={toggleSidebar}
        onResizeSidebar={(width) => {
          onPreferences({ ...preferences, sidebarWidth: width });
        }}
        {...(route.screen === "tasks" ? {} : { screenTitle: view.title })}
        showSync={snapshot.profile?.kind === "connected"}
        destinationHref={destinationPath}
        taskHref={taskHref}
        browseActive={route.screen === "browse"}
        browseHref="/browse"
        onBrowse={() => {
          go("/browse");
        }}
        voiceNotesActive={route.screen === "voice-notes"}
        voiceNotesHref="/voice-notes"
        voiceNotesCount={voiceNotesBadgeCount(data.voiceNotes)}
        onVoiceNotes={() => {
          go("/voice-notes");
        }}
        onSearch={changeSearch}
        onOpenSearch={showSearch}
        onOpenSettings={() => {
          go("/settings");
        }}
        settingsHref="/settings"
        onDestination={navigateDestination}
        onUpcomingOffset={(offset) => {
          go(upcomingPath(currentDay, offset));
        }}
        {...(route.upcomingDay === null
          ? {}
          : { upcomingDay: route.upcomingDay })}
        onUpcomingDay={(date) => {
          go(changeQuery("/upcoming", "", { date }));
        }}
        upcomingDayHref={(date) => changeQuery("/upcoming", "", { date })}
        onToggle={mutations.toggle}
        onOpen={openTask}
        onCloseInspector={closeTask}
        onCapture={openCapture}
        onCommand={mutations.onCommand}
        onAskDelete={setTaskToDelete}
        onAdd={(title) => {
          const project = destination.kind === "project" ? destination.id : "";
          void mutations.onCommand({
            type: "TaskAdd",
            args: {
              title,
              project_id: project,
              ...(destination.kind === "section" &&
              destination.section === "today"
                ? { due_date: currentDay }
                : {}),
            },
          });
        }}
        onRefresh={() => {
          void workspaceEngine.sync();
        }}
        onSignOut={() => {
          workspaceEngine.signOut();
        }}
        inspector={inspector}
        listActions={listActions}
        listBody={listBody}
        settingsAction={
          <Link className="text-button" to="/settings">
            Settings
          </Link>
        }
        groupActions={createTaskGroupActions({
          canWrite,
          today: currentDay,
          timeZone,
          onCommand: mutations.onCommand,
        })}
        capture={captureDialog}
      />

      <WorkspaceOverlays
        data={data}
        canWrite={canWrite}
        today={currentDay}
        timeZone={timeZone}
        paletteOpen={paletteOpen}
        shortcutsOpen={shortcutsOpen}
        quickModal={quickModal}
        undo={mutations.undo}
        selected={selected}
        routeTaskId={route.taskId}
        taskToDelete={taskToDelete}
        blocker={blocker}
        onClosePalette={() => {
          setPaletteOpen(false);
        }}
        onCloseShortcuts={() => {
          setShortcutsOpen(false);
        }}
        onCloseQuickModal={() => {
          setQuickModal(null);
        }}
        onDestination={navigateDestination}
        onOpenTask={openTask}
        onCloseTask={closeTask}
        onCapture={() => {
          openCapture();
        }}
        onOpenSearch={showSearch}
        onOpenSettings={() => {
          go("/settings");
        }}
        onToggleSidebar={toggleSidebar}
        onOpenShortcuts={() => {
          setShortcutsOpen(true);
        }}
        onCommand={mutations.onCommand}
        onPerformUndo={mutations.performUndo}
        onDismissUndo={mutations.dismissUndo}
        onDismissDelete={() => {
          setTaskToDelete(null);
        }}
        onClearDirty={() => {
          setDirty(false);
        }}
        onReportError={mutations.reportError}
      />
    </>
  );
}
