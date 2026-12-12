import type { Project, SyncCommand } from "@shepherdjerred/facet-protocol";
import { useState } from "react";
import { DecisionDialog, WorkspaceDialog } from "#app/workspace-dialog.tsx";
import type { WorkspaceData } from "#sync/sync.ts";
import { Icon } from "#ui/icons.tsx";
import { Popover } from "#ui/popover.tsx";
import type { CivilDay } from "./civil-day.ts";
import {
  DisplayProjectSection,
  ManageProjectDialog,
} from "./helpers/display-sections.tsx";
import { EntityEditor, type Entity } from "./organization-editor.tsx";
import type { CommandHandler } from "./workspace-commands.ts";
import {
  activeFilters,
  activeLabels,
  activeProjects,
  defaultProjectPreferences,
  type Destination,
  type ProjectPreferences,
} from "./workspace.ts";
import "./workspace-features.css";

type OrganizationProps = {
  data: WorkspaceData;
  destination: Destination;
  onCommand: CommandHandler;
  preferences?: ProjectPreferences;
  onPreferences?: (preferences: ProjectPreferences) => void;
  onOpenGlobalBoard?: () => void;
  today: CivilDay;
  timeZone: string;
  canWrite?: boolean;
};

function currentEntity(
  data: WorkspaceData,
  destination: Destination,
): Entity | undefined {
  switch (destination.kind) {
    case "project": {
      const value = activeProjects(data.projects).find(
        (item) => item.id === destination.id && !item.is_inbox,
      );
      return value === undefined ? undefined : { kind: "project", value };
    }
    case "label": {
      const value = activeLabels(data.labels).find(
        (item) => item.id === destination.id,
      );
      return value === undefined ? undefined : { kind: "label", value };
    }
    case "filter": {
      const value = activeFilters(data.filters).find(
        (item) => item.id === destination.id,
      );
      return value === undefined ? undefined : { kind: "filter", value };
    }
    case "section":
      return undefined;
  }
}

function deleteCommand(entity: Entity): SyncCommand | undefined {
  const id = entity.value?.id;
  if (id === undefined) return undefined;
  switch (entity.kind) {
    case "project":
      return { type: "ProjectDelete", args: { id } };
    case "section":
      return { type: "SectionDelete", args: { id } };
    case "label":
      return { type: "LabelDelete", args: { id } };
    case "filter":
      return { type: "FilterDelete", args: { id } };
  }
}

function DisplayEntityMenu(props: {
  current: Entity;
  project: Project | undefined;
  onEdit: (entity: Entity) => void;
  onRemove: (entity: Entity) => void;
  onArchive: (project: Project) => void;
  onManageTools: () => void;
}) {
  const { current, project } = props;
  return (
    <section className="display-section">
      <p className="display-section-title">
        {project === undefined ? current.kind : "Project"}
      </p>
      <div className="display-action-list">
        <button
          type="button"
          className="row-menu-item"
          onClick={() => {
            props.onEdit(current);
          }}
        >
          <Icon name="edit" />
          <span>Edit {current.kind}</span>
        </button>
        {project === undefined ? null : (
          <>
            <button
              type="button"
              className="row-menu-item"
              onClick={() => {
                props.onEdit({ kind: "section", projectId: project.id });
              }}
            >
              <Icon name="plus" />
              <span>New section</span>
            </button>
            <button
              type="button"
              className="row-menu-item"
              onClick={props.onManageTools}
            >
              <Icon name="sliders" />
              <span>Manage sections & bulk move</span>
            </button>
            <button
              type="button"
              className="row-menu-item"
              onClick={() => {
                props.onArchive(project);
              }}
            >
              <Icon name="folder" />
              <span>Archive project</span>
            </button>
          </>
        )}
        <button
          type="button"
          className="row-menu-item is-danger"
          onClick={() => {
            props.onRemove(current);
          }}
        >
          <Icon name="trash" />
          <span>Delete {current.kind}</span>
        </button>
      </div>
    </section>
  );
}

function DisplayWorkspaceMenu(props: {
  archived: readonly Project[];
  onCreate: (entity: Entity) => void;
  onRestore: (project: Project) => void;
}) {
  return (
    <>
      <section className="display-section">
        <p className="display-section-title">Workspace</p>
        <div className="display-action-list">
          <button
            type="button"
            className="row-menu-item"
            onClick={() => {
              props.onCreate({ kind: "project" });
            }}
          >
            <Icon name="plus" />
            <span>New project</span>
          </button>
          <button
            type="button"
            className="row-menu-item"
            onClick={() => {
              props.onCreate({ kind: "label" });
            }}
          >
            <Icon name="tag" />
            <span>New label</span>
          </button>
          <button
            type="button"
            className="row-menu-item"
            onClick={() => {
              props.onCreate({ kind: "filter" });
            }}
          >
            <Icon name="filter" />
            <span>New filter</span>
          </button>
        </div>
      </section>
      {props.archived.length === 0 ? null : (
        <section className="display-section">
          <p className="display-section-title">Archived projects</p>
          <ul className="display-archived-list">
            {props.archived.map((item) => (
              <li key={item.id}>
                <span>{item.name}</span>
                <button
                  type="button"
                  className="text-button"
                  onClick={() => {
                    props.onRestore(item);
                  }}
                >
                  Restore
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

function OrganizationDialogs(props: {
  data: WorkspaceData;
  today: CivilDay;
  timeZone: string;
  project: Project | undefined;
  canReorder: boolean;
  edit: Entity | undefined;
  remove: Entity | undefined;
  manageToolsOpen: boolean;
  onCommand: CommandHandler;
  onEdit: (entity: Entity | undefined) => void;
  onRemove: (entity: Entity | undefined) => void;
  onCloseManage: () => void;
}) {
  return (
    <>
      {props.edit === undefined ? null : (
        <WorkspaceDialog
          title={
            props.edit.value === undefined
              ? `New ${props.edit.kind}`
              : `Edit ${props.edit.kind}`
          }
          className="entity-dialog"
          onDismiss={() => {
            props.onEdit(undefined);
          }}
        >
          <EntityEditor
            key={`${props.edit.kind}-${props.edit.value?.id ?? "new"}`}
            entity={props.edit}
            data={props.data}
            today={props.today}
            timeZone={props.timeZone}
            onCommand={props.onCommand}
            onClose={() => {
              props.onEdit(undefined);
            }}
          />
        </WorkspaceDialog>
      )}

      {props.remove === undefined ? null : (
        <DecisionDialog
          title={`Delete ${props.remove.kind}?`}
          detail={props.remove.value?.name ?? ""}
          action="Confirm delete"
          onDismiss={() => {
            props.onRemove(undefined);
          }}
          onDecision={() => {
            const target = props.remove;
            const command =
              target === undefined ? undefined : deleteCommand(target);
            if (command !== undefined && target !== undefined) {
              void props.onCommand(command, {
                notice: `Deleted ${target.kind}`,
              });
            }
            props.onRemove(undefined);
          }}
        />
      )}

      {props.manageToolsOpen && props.project !== undefined ? (
        <ManageProjectDialog
          data={props.data}
          project={props.project}
          canReorder={props.canReorder}
          onCommand={props.onCommand}
          onEdit={props.onEdit}
          onRemove={props.onRemove}
          onClose={props.onCloseManage}
        />
      ) : null}
    </>
  );
}

export function OrganizationTools(props: OrganizationProps) {
  const [open, setOpen] = useState(false);
  const [edit, setEdit] = useState<Entity>();
  const [remove, setRemove] = useState<Entity>();
  const [manageToolsOpen, setManageToolsOpen] = useState(false);

  const current = currentEntity(props.data, props.destination);
  const project = current?.kind === "project" ? current.value : undefined;
  const canWrite = props.canWrite !== false;
  const isGlobalBoard =
    props.destination.kind === "section" &&
    props.destination.section === "board";

  const display =
    project === undefined || props.onPreferences === undefined
      ? null
      : {
          preferences: props.preferences ?? defaultProjectPreferences,
          onPreferences: props.onPreferences,
        };

  if (!canWrite && display === null && props.onOpenGlobalBoard === undefined)
    return null;

  const archived = props.data.projects.filter(
    (item) => item.is_archived && !item.is_deleted,
  );

  function archive(item: Project, value: boolean): void {
    void props.onCommand(
      { type: "ProjectUpdate", args: { id: item.id, is_archived: value } },
      { notice: value ? "Archived project" : "Restored project" },
    );
  }

  return (
    <div className="display-tools">
      <Popover
        open={open}
        onClose={() => {
          setOpen(false);
        }}
        align="end"
        className="display-popover"
        label="Display options"
        trigger={
          <button
            type="button"
            className="display-trigger"
            aria-expanded={open}
            onClick={() => {
              setOpen((currentOpen) => !currentOpen);
            }}
          >
            <Icon name="sliders" />
            <span>Display</span>
          </button>
        }
      >
        <div className="display-panel">
          {display === null ? null : (
            <DisplayProjectSection
              {...display}
              onLayoutSelect={() => {
                setOpen(false);
              }}
            />
          )}

          {props.onOpenGlobalBoard !== undefined && !isGlobalBoard ? (
            <section className="display-section">
              <p className="display-section-title">View</p>
              <button
                type="button"
                className="row-menu-item"
                onClick={() => {
                  setOpen(false);
                  props.onOpenGlobalBoard?.();
                }}
              >
                <Icon name="board" />
                <span>Global Priority Board</span>
              </button>
            </section>
          ) : null}

          {canWrite ? (
            <DisplayWorkspaceMenu
              archived={archived}
              onCreate={(entity) => {
                setOpen(false);
                setEdit(entity);
              }}
              onRestore={(item) => {
                archive(item, false);
              }}
            />
          ) : null}

          {canWrite && current !== undefined ? (
            <DisplayEntityMenu
              current={current}
              project={project}
              onEdit={(entity) => {
                setOpen(false);
                setEdit(entity);
              }}
              onRemove={(entity) => {
                setOpen(false);
                setRemove(entity);
              }}
              onArchive={(item) => {
                setOpen(false);
                archive(item, true);
              }}
              onManageTools={() => {
                setOpen(false);
                setManageToolsOpen(true);
              }}
            />
          ) : null}
        </div>
      </Popover>

      <OrganizationDialogs
        data={props.data}
        today={props.today}
        timeZone={props.timeZone}
        project={project}
        canReorder={
          display?.preferences.grouping === "section" &&
          display.preferences.sort === "manual"
        }
        edit={edit}
        remove={remove}
        manageToolsOpen={manageToolsOpen}
        onCommand={props.onCommand}
        onEdit={setEdit}
        onRemove={setRemove}
        onCloseManage={() => {
          setManageToolsOpen(false);
        }}
      />
    </div>
  );
}
