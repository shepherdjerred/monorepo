import { useEffect, useRef, type ReactNode, type RefObject } from "react";
import {
  dayNumber,
  formatMonthDay,
  type CivilDay,
} from "#workspace/civil-day.ts";
import type { Destination, WorkspaceView } from "#workspace/workspace.ts";
import { Icon, TodayCalendarIcon, type IconName } from "./icons.tsx";
import {
  focusTaskTarget,
  nextFocusAfterRemovingRows,
} from "./tasks/task-list-focus.ts";

function sectionIcon(destination: Destination): IconName {
  if (destination.kind === "project") return "hash";
  if (destination.kind === "label") return "tag";
  if (destination.kind === "filter") return "filter";
  switch (destination.section) {
    case "inbox":
      return "tray";
    case "today":
      return "calendar";
    case "upcoming":
      return "calendar";
    case "completed":
      return "check";
    case "board":
      return "board";
  }
}

export function useInspectorFocus(
  focusKey: string | null,
  activeId: string | null,
  visibleTaskIds: readonly string[],
  headingRef: RefObject<HTMLHeadingElement | null>,
) {
  const detailRef = useRef<HTMLElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const previousFocusKey = useRef<string | null>(null);
  const previousTaskId = useRef<string | null>(null);
  const previousIds = useRef<readonly string[]>(visibleTaskIds);

  useEffect(() => {
    if (focusKey !== null && focusKey !== previousFocusKey.current) {
      detailRef.current?.focus({ preventScroll: true });
    } else if (focusKey === null && previousTaskId.current !== null) {
      const next = nextFocusAfterRemovingRows(
        { kind: "title", taskId: previousTaskId.current },
        previousIds.current,
        visibleTaskIds,
      );
      focusTaskTarget(listRef.current, next, headingRef.current);
    }
    previousFocusKey.current = focusKey;
    previousTaskId.current = activeId;
    previousIds.current = visibleTaskIds;
  }, [activeId, focusKey, headingRef, visibleTaskIds]);

  return { detailRef, listRef };
}

function headerIcon(props: {
  browseActive: boolean;
  screenTitle: string | undefined;
  destination: Destination;
}): IconName {
  if (props.browseActive) return "grid";
  if (props.screenTitle === undefined) return sectionIcon(props.destination);
  switch (props.screenTitle) {
    case "Search":
      return "search";
    case "Settings":
      return "settings";
    case "Voice Notes":
      return "waveform";
    default:
      return sectionIcon(props.destination);
  }
}

export function WorkspaceListHeader(props: {
  view: WorkspaceView;
  destination: Destination;
  today: CivilDay;
  browseActive: boolean;
  screenTitle?: string | undefined;
  hasListBody: boolean;
  headingRef: RefObject<HTMLHeadingElement | null>;
}) {
  const title = props.browseActive
    ? "Browse"
    : (props.screenTitle ?? props.view.title);
  const isToday =
    !props.browseActive &&
    props.screenTitle === undefined &&
    props.destination.kind === "section" &&
    props.destination.section === "today";
  const icon = headerIcon({
    browseActive: props.browseActive,
    screenTitle: props.screenTitle,
    destination: props.destination,
  });
  const taskCount = props.view.groups.reduce(
    (sum, group) => sum + group.tasks.length,
    0,
  );
  const isTaskList =
    !props.browseActive &&
    props.screenTitle === undefined &&
    !props.hasListBody;

  return (
    <header className="list-heading">
      <div className="list-heading-title">
        <span className="section-icon">
          {isToday ? (
            <TodayCalendarIcon day={dayNumber(props.today)} />
          ) : (
            <Icon name={icon} />
          )}
        </span>
        <div>
          <h1 ref={props.headingRef} tabIndex={-1}>
            {title}
          </h1>
          {isTaskList ? (
            <p className="task-count">
              {isToday ? (
                <>
                  <time dateTime={props.today}>
                    {formatMonthDay(props.today)}
                  </time>
                  <span aria-hidden="true"> · </span>
                </>
              ) : null}
              {taskCount === 1 ? "1 task" : `${taskCount.toString()} tasks`}
            </p>
          ) : null}
        </div>
      </div>
    </header>
  );
}

export function WorkspaceInspectorModal(props: {
  error: string | null;
  notice?: ReactNode;
  inspector?: ReactNode;
  onCloseInspector: () => void;
  detailRef: RefObject<HTMLElement | null>;
}) {
  return (
    <div className="task-detail-backdrop">
      <button
        type="button"
        className="task-detail-backdrop-dismiss"
        aria-label="Close task details"
        tabIndex={-1}
        style={{
          position: "absolute",
          inset: 0,
          border: 0,
          padding: 0,
          background: "transparent",
          cursor: "default",
        }}
        onClick={props.onCloseInspector}
      />
      <section
        className="task-detail"
        id="task-detail"
        ref={props.detailRef}
        tabIndex={-1}
        aria-label="Task details"
        style={{ position: "relative", zIndex: 1 }}
      >
        {props.error === null ? null : (
          <p className="alert workspace-alert detail-alert" role="alert">
            {props.error}
          </p>
        )}
        {props.notice === undefined || props.notice === null ? null : (
          <div className="detail-alert">{props.notice}</div>
        )}
        {props.inspector}
      </section>
    </div>
  );
}
