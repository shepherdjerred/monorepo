import type { Task } from "@shepherdjerred/facet-protocol";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { Link } from "react-router";
import { workspaceEngine } from "#sync/workspace-engine.ts";
import { ConnectScreen } from "#ui/connect-screen.tsx";
import { WorkspaceScreen } from "#ui/workspace-screen.tsx";
import { today } from "#workspace/civil-day.ts";
import { OrganizationTools } from "#workspace/organization.tsx";
import { workspaceView } from "#workspace/workspace-view.ts";
import {
  defaultProjectPreferences,
  inactiveProjectIds,
} from "#workspace/workspace.ts";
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
import { BoardDeleteDialog, DecisionDialog } from "./workspace-dialog.tsx";
import { stableTaskKey, useWorkspaceLocation } from "./workspace-location.ts";
import { useWorkspaceMutations } from "./workspace-mutations.ts";
import { voiceNotesBadgeCount } from "#workspace/voice-notes-model.ts";
import {
  createTaskGroupActions,
  UpdateBanner,
  workspaceBody,
} from "./workspace-parts.tsx";

const headings = {
  browse: "Browse",
  search: "Search",
  settings: "Settings",
  "voice-notes": "Voice Notes",
  missing: "Page unavailable",
};

function statusText(
  status: ReturnType<typeof workspaceEngine.getSnapshot>,
): string | null {
  if (status.syncStatus === "local") return "On this device";
  if (status.syncStatus === "syncing") return "Syncing…";
  if (status.syncStatus === "offline") return "Offline";
  if (status.pendingCount > 0)
    return `${status.pendingCount.toString()} pending`;
  return status.syncStatus === "synced" ? "Up to date" : null;
}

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
  const { snapshot } = props;
  const { data, canWrite } = snapshot;
  const [dirty, setDirty] = useState(false);
  const [taskToDelete, setTaskToDelete] = useState<Task | null>(null);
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
  const {
    onCommand,
    toggle,
    undo,
    performUndo,
    mutationError,
    dismissError,
    reportError,
  } = useWorkspaceMutations(data.tasks, props.preferences.sound);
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
  const view = useMemo(
    () =>
      route.screen === "tasks"
        ? activeView
        : { title: headings[route.screen], groups: [], week: [] },
    [activeView, route.screen],
  );
  const selected = useMemo(
    () =>
      data.tasks.find(
        (task) =>
          task.id === taskId &&
          !task.is_deleted &&
          !inactiveProjects.has(task.project_id),
      ) ??
      data.tasks.find((task) => task.id === taskId && !task.is_deleted) ??
      null,
    [data.tasks, inactiveProjects, taskId],
  );
  const editorKey =
    selected === null
      ? null
      : stableTaskKey(selected.id, snapshot.tempIdMapping);

  const { openCapture, captureGroup, captureDialog } = useCapture({
    data,
    destination,
    today: currentDay,
    timeZone,
    selectedDay: route.upcomingDay,
    canWrite,
    onCommand,
  });

  useWorkspaceKeys({
    search: showSearch,
    closeTask,
    taskOpen: selected !== null,
  });

  useEffect(() => {
    document.title = `${selected?.title ?? view.title} · Facet`;
  }, [selected?.title, view.title]);

  const listActions =
    route.screen === "tasks" || route.screen === "browse" ? (
      <OrganizationTools
        data={data}
        destination={destination}
        onCommand={onCommand}
        today={currentDay}
        timeZone={timeZone}
        canWrite={canWrite}
        {...(projectId === null ? {} : { preferences: projectPreferences })}
        onPreferences={projectDisplay.save}
      />
    ) : null;
  const listBody = workspaceBody({
    ...props,
    navigation,
    projectId,
    projectPreferences,
    mutations: { onCommand, toggle },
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
        onCommand={onCommand}
        canWrite={canWrite}
        tempIdMapping={snapshot.tempIdMapping}
        onDirtyChange={setDirty}
        onClose={closeTask}
        onToggle={() => {
          toggle(selected);
        }}
        onOpenTask={openTask}
      />
    );
  const errorNotice =
    mutationError === null ? null : (
      <div className="alert workspace-alert workspace-alert-bar" role="alert">
        <span>{mutationError}</span>
        <button type="button" className="text-button" onClick={dismissError}>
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
        onDestination={(next) => {
          go(destinationPath(next));
        }}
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
        onToggle={toggle}
        onOpen={openTask}
        onCloseInspector={closeTask}
        onCapture={openCapture}
        onAdd={(title) => {
          const project = destination.kind === "project" ? destination.id : "";
          void onCommand({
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
          onCapture: captureGroup,
          today: currentDay,
          timeZone,
          onCommand,
        })}
        statusAction={
          undo === null ? null : (
            <div className="undo-bar" role="status">
              {undo.label}
              <button
                type="button"
                className="text-button"
                onClick={() => {
                  void performUndo();
                }}
              >
                Undo
              </button>
            </div>
          )
        }
        capture={captureDialog}
      />
      {selected === null && route.taskId !== null ? (
        <div className="missing-task" role="status">
          This task is unavailable.
          <button type="button" className="text-button" onClick={closeTask}>
            Dismiss
          </button>
        </div>
      ) : null}
      {blocker.state === "blocked" ? (
        <DecisionDialog
          title="Discard changes?"
          detail="You have an unsaved task edit."
          action="Discard changes"
          onDismiss={blocker.reset}
          onDecision={() => {
            if (selected !== null) {
              void reportAction(
                () => workspaceEngine.clearDraft(selected.id),
                reportError,
              );
            }
            setDirty(false);
            blocker.proceed();
          }}
        />
      ) : null}
      <BoardDeleteDialog
        task={taskToDelete}
        onDismiss={() => {
          setTaskToDelete(null);
        }}
        onCommand={onCommand}
      />
    </>
  );
}
