import type { Task } from "@shepherdjerred/facet-protocol";
import { useSyncExternalStore } from "react";
import { Link } from "react-router";
import type { workspaceEngine } from "#sync/workspace-engine.ts";
import { BulkSchedule, WorkspaceBoard } from "#workspace/workspace-board.tsx";
import { WorkspaceSearch } from "#workspace/workspace-search.tsx";
import type { ProjectPreferences, TaskGroup } from "#workspace/workspace.ts";
import { offlineShell } from "./offline-shell.ts";
import type { usePreferences } from "./preferences.ts";
import { changeQuery, destinationPath } from "./routes.ts";
import { WorkspaceSettings } from "./settings.tsx";
import { WorkspaceConnection } from "./workspace-connection.tsx";
import { DecisionDialog } from "./workspace-dialog.tsx";
import type { useWorkspaceLocation } from "./workspace-location.ts";
import type { useWorkspaceMutations } from "./workspace-mutations.ts";

export function UpdateBanner() {
  const shell = useSyncExternalStore(
    offlineShell.subscribe,
    offlineShell.getSnapshot,
  );
  if (!shell.updateAvailable) return null;
  return (
    <div className="update-banner" role="status">
      <span>Update available</span>
      <div className="banner-actions">
        <button
          type="button"
          className="primary"
          onClick={() => {
            offlineShell.applyUpdate();
          }}
        >
          Reload
        </button>
        <button
          type="button"
          className="text-button"
          onClick={() => {
            offlineShell.dismissUpdate();
          }}
        >
          Dismiss
        </button>
      </div>
    </div>
  );
}

export function BoardDeleteDialog(props: {
  task: Task | null;
  onDismiss: () => void;
  onCommand: ReturnType<typeof useWorkspaceMutations>["onCommand"];
}) {
  const { task, onDismiss, onCommand } = props;
  if (task === null) return null;
  return (
    <DecisionDialog
      title="Delete task?"
      detail={task.title}
      action="Delete task"
      onDismiss={onDismiss}
      onDecision={() => {
        onDismiss();
        void onCommand({ type: "TaskDelete", args: { id: task.id } });
      }}
    />
  );
}

export function TaskGroupActions(props: {
  group: TaskGroup;
  today: string;
  timeZone: string;
  canWrite: boolean;
  onCapture: (group: TaskGroup) => void;
  onCommand: ReturnType<typeof useWorkspaceMutations>["onCommand"];
}) {
  if (!props.canWrite) return null;
  const { group } = props;
  return (
    <>
      {group.civilDate === undefined && group.sectionId === undefined ? null : (
        <button
          type="button"
          className="text-button"
          onClick={() => {
            props.onCapture(group);
          }}
        >
          Add task
        </button>
      )}
      {group.overdue && group.tasks.length > 0 ? (
        <BulkSchedule
          tasks={group.tasks}
          today={props.today}
          timeZone={props.timeZone}
          onCommand={props.onCommand}
        />
      ) : null}
    </>
  );
}

export type WorkspaceBodyInput = {
  snapshot: ReturnType<typeof workspaceEngine.getSnapshot>;
  preferences: ReturnType<typeof usePreferences>[0];
  onPreferences: ReturnType<typeof usePreferences>[1];
  navigation: ReturnType<typeof useWorkspaceLocation>;
  projectId: string | null;
  projectPreferences: ProjectPreferences;
  onAskDelete: (task: Task) => void;
  mutations: Pick<
    ReturnType<typeof useWorkspaceMutations>,
    "onCommand" | "toggle"
  >;
};

export function workspaceBody(props: WorkspaceBodyInput) {
  const { navigation, snapshot } = props;
  const { route, go, changeSearch, openTask, search, taskHref } = navigation;
  switch (route.screen) {
    case "settings":
      return (
        <WorkspaceSettings
          preferences={props.preferences}
          onPreferences={props.onPreferences}
          connection={<WorkspaceConnection snapshot={snapshot} />}
        />
      );
    case "search":
      return (
        <WorkspaceSearch
          data={snapshot.data}
          query={route.query}
          onQuery={changeSearch}
          includeCompleted={route.includeCompleted}
          taskHref={taskHref}
          destinationHref={destinationPath}
          onIncludeCompleted={(included) => {
            go(
              changeQuery("/search", search, {
                completed: included ? "1" : null,
              }),
            );
          }}
          onOpenTask={openTask}
          onDestination={(next) => {
            go(destinationPath(next));
          }}
        />
      );
    case "missing":
      return (
        <p className="empty">
          This page could not be opened. <Link to="/today">Go to Today</Link>
        </p>
      );
    case "tasks":
      if (
        props.projectId === null ||
        props.projectPreferences.layout !== "board"
      )
        return;
      return (
        <WorkspaceBoard
          data={snapshot.data}
          projectId={props.projectId}
          preferences={props.projectPreferences}
          taskHref={taskHref}
          onOpenTask={openTask}
          onCommand={props.mutations.onCommand}
          onToggle={props.mutations.toggle}
          onAskDelete={props.onAskDelete}
          canWrite={snapshot.canWrite}
        />
      );
    case "browse":
      return;
  }
}
