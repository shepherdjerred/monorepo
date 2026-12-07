import type { Project } from "@shepherdjerred/facet-protocol";
import { WorkspaceDialog } from "#app/workspace-dialog.tsx";
import type { WorkspaceData } from "#sync/sync.ts";
import { Icon } from "#ui/icons.tsx";
import type { Entity } from "#workspace/organization-editor.tsx";
import {
  BatchMove,
  ProjectTaskOrdering,
} from "#workspace/project-bulk-move.tsx";
import type { CommandHandler } from "#workspace/workspace-commands.ts";
import { sectionsIn, type ProjectPreferences } from "#workspace/workspace.ts";

export function DisplayProjectSection(props: {
  preferences: ProjectPreferences;
  onPreferences: (preferences: ProjectPreferences) => void;
  onLayoutSelect?: () => void;
}) {
  const { preferences, onPreferences } = props;
  return (
    <section className="display-section">
      <p className="display-section-title">Layout</p>
      <div className="layout-segmented" role="group" aria-label="Layout">
        <button
          type="button"
          className={preferences.layout === "list" ? "is-active" : undefined}
          aria-pressed={preferences.layout === "list"}
          onClick={() => {
            onPreferences({ ...preferences, layout: "list" });
            props.onLayoutSelect?.();
          }}
        >
          <Icon name="list" />
          <span>List</span>
        </button>
        <button
          type="button"
          className={preferences.layout === "board" ? "is-active" : undefined}
          aria-pressed={preferences.layout === "board"}
          onClick={() => {
            onPreferences({ ...preferences, layout: "board" });
            props.onLayoutSelect?.();
          }}
        >
          <Icon name="board" />
          <span>Board</span>
        </button>
      </div>
      <div className="display-select-grid">
        <label className="display-select-row">
          <span>Grouping</span>
          <select
            value={preferences.grouping}
            onChange={(event) => {
              onPreferences({
                ...preferences,
                grouping:
                  event.target.value === "priority" ? "priority" : "section",
              });
            }}
          >
            <option value="section">Section</option>
            <option value="priority">Priority</option>
          </select>
        </label>
        <label className="display-select-row">
          <span>Sorting</span>
          <select
            value={preferences.sort}
            onChange={(event) => {
              const sort = event.target.value;
              if (
                sort === "manual" ||
                sort === "title" ||
                sort === "priority"
              ) {
                onPreferences({ ...preferences, sort });
              }
            }}
          >
            <option value="manual">Manual order</option>
            <option value="title">Title</option>
            <option value="priority">Priority</option>
          </select>
        </label>
      </div>
      <label className="display-toggle-row">
        <span>Show completed tasks</span>
        <input
          type="checkbox"
          checked={preferences.showCompleted === true}
          onChange={(event) => {
            onPreferences({
              ...preferences,
              showCompleted: event.target.checked,
            });
          }}
        />
      </label>
    </section>
  );
}

export function ManageProjectDialog(props: {
  data: WorkspaceData;
  project: Project;
  canReorder: boolean;
  onCommand: CommandHandler;
  onEdit: (entity: Entity) => void;
  onRemove: (entity: Entity) => void;
  onClose: () => void;
}) {
  const sections = sectionsIn(props.data, props.project.id);
  return (
    <WorkspaceDialog
      title={`Manage ${props.project.name}`}
      className="entity-dialog"
      onDismiss={props.onClose}
    >
      <div className="feature-management">
        <div className="feature-actions">
          <h2>Manage {props.project.name}</h2>
          <button type="button" className="text-button" onClick={props.onClose}>
            Close
          </button>
        </div>
        {sections.length > 0 ? (
          <div className="feature-management">
            {sections.map((section) => (
              <div key={section.id} className="feature-chips">
                <strong>{section.name}</strong>
                <button
                  className="text-button"
                  type="button"
                  onClick={() => {
                    props.onClose();
                    props.onEdit({
                      kind: "section",
                      projectId: props.project.id,
                      value: section,
                    });
                  }}
                >
                  Rename
                </button>
                <button
                  className="text-button"
                  type="button"
                  onClick={() => {
                    props.onClose();
                    props.onRemove({
                      kind: "section",
                      projectId: props.project.id,
                      value: section,
                    });
                  }}
                >
                  Delete section
                </button>
              </div>
            ))}
          </div>
        ) : null}
        <BatchMove
          key={props.project.id}
          data={props.data}
          project={props.project}
          onCommand={props.onCommand}
        />
        {props.canReorder ? (
          <ProjectTaskOrdering
            data={props.data}
            projectId={props.project.id}
            onCommand={props.onCommand}
          />
        ) : null}
      </div>
    </WorkspaceDialog>
  );
}
