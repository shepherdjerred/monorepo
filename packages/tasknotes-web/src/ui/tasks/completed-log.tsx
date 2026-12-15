import type { Project, Task } from "@shepherdjerred/facet-protocol";
import type { CivilDay } from "#workspace/civil-day.ts";
import { swatchColor } from "#workspace/palette/swatches.ts";
import {
  formatDueTime,
  groupCompletedByDay,
} from "#workspace/helpers/text-preview.ts";
import { EmptyState } from "#ui/empty-state.tsx";
import { Icon } from "#ui/icons.tsx";
import { WorkspaceLink } from "#ui/sidebar-parts.tsx";

export function CompletedLog(props: {
  tasks: readonly Task[];
  projects: readonly Project[];
  today: CivilDay;
  timeZone: string;
  selectedId?: string | undefined;
  canWrite: boolean;
  taskHref?: ((task: Task) => string) | undefined;
  onToggle: (task: Task) => void;
  onOpen: (task: Task) => void;
}) {
  if (props.tasks.length === 0) {
    return <EmptyState title="Completed" />;
  }
  const projectById = new Map(
    props.projects.map((project) => [project.id, project]),
  );
  const groups = groupCompletedByDay(props.tasks, props.today, props.timeZone);

  return (
    <div id="tasks" className="completed-log">
      {groups.map((group) => (
        <section key={group.day} className="group completed-day-group">
          <div className="group-heading">
            <h2>{group.heading}</h2>
            <span className="completed-day-count">{group.tasks.length}</span>
          </div>
          <ul className="tasks">
            {group.tasks.map((task) => {
              const project = projectById.get(task.project_id);
              const completedStamp = task.completed_at ?? task.updated_at;
              const timeLabel = formatDueTime(completedStamp, props.timeZone);
              return (
                <li
                  key={task.id}
                  className={
                    props.selectedId === task.id ? "task is-selected" : "task"
                  }
                  data-completed="true"
                  data-priority={task.priority}
                >
                  <div className="task-row-content">
                    <div className="task-gutter">
                      <label className="complete">
                        <input
                          type="checkbox"
                          checked
                          disabled={!props.canWrite}
                          data-task-complete={task.id}
                          aria-label={`Reopen ${task.title}`}
                          onChange={() => {
                            props.onToggle(task);
                          }}
                        />
                        <span className="visually-hidden">
                          Reopen {task.title}
                        </span>
                      </label>
                    </div>
                    <div className="task-main">
                      <WorkspaceLink
                        className="task-open"
                        current={props.selectedId === task.id}
                        href={props.taskHref?.(task)}
                        taskId={task.id}
                        onActivate={() => {
                          props.onOpen(task);
                        }}
                      >
                        <span className="task-line">
                          <span className="task-title">{task.title}</span>
                        </span>
                        <span className="task-meta">
                          {timeLabel === "" ? null : (
                            <span className="task-meta-item">
                              <Icon name="clock" />
                              <time dateTime={completedStamp}>{timeLabel}</time>
                            </span>
                          )}
                        </span>
                      </WorkspaceLink>
                      {project === undefined ? null : (
                        <div className="task-trailing">
                          <span className="task-project-right">
                            <span className="task-project-name">
                              {project.name}
                            </span>
                            <span
                              className="task-project-hash"
                              style={{ color: swatchColor(project.color) }}
                              aria-hidden="true"
                            >
                              <Icon name={project.is_inbox ? "tray" : "hash"} />
                            </span>
                          </span>
                        </div>
                      )}
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </div>
  );
}
