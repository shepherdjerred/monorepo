import { useRef, useState } from "react";
import { Link, useLocation } from "react-router";
import { ArrowDown, ArrowUp, Ellipsis, Pencil, Trash2 } from "lucide-react";
import type { BootstrapData } from "#client/data/api.ts";
import { useCurrentActor } from "#client/data/identity.ts";
import {
  Dialog,
  Menu,
  MenuItem,
  MenuSeparator,
} from "@shepherdjerred/console-ui";
import { deleteView, reorderViews, updateView } from "./view-mutations.ts";
import { viewDialog, withViewDialog } from "./save-view.tsx";
import { ViewIcon } from "./view-icons.tsx";
import {
  moveView,
  reorderTo,
  savedViewParam,
  scopedParams,
  viewMatches,
  viewParamsFrom,
  viewUrl,
  visibleViews,
  type SavedView,
} from "./view-params.ts";

const dragType = "application/x-tracker-view";

/** Whether the list shown is this view, or was opened from it. */
function useActiveView(teamKey: string | undefined) {
  const location = useLocation();
  const me = useCurrentActor().key;
  const search = new URLSearchParams(location.search);
  const onList =
    location.pathname === "/issues" || location.pathname === "/board";
  const current = viewParamsFrom(search, {
    board: location.pathname === "/board",
    teamKey,
    me,
  });
  return (view: SavedView) =>
    onList &&
    (search.get(savedViewParam) === view.id || viewMatches(view, current));
}

function ViewActions({
  view,
  index,
  count,
  disabled,
  open,
  setOpen,
  edit,
  remove,
  move,
}: {
  view: SavedView;
  index: number;
  count: number;
  disabled: boolean;
  open: boolean;
  setOpen: (open: boolean) => void;
  edit: () => void;
  remove: () => void;
  move: (delta: number) => void;
}) {
  return (
    <Menu
      open={open}
      onOpenChange={setOpen}
      label={`Actions for view ${view.name}`}
      trigger={
        <button
          type="button"
          className="icon-button view-actions"
          aria-label={`Actions for view ${view.name}`}
          disabled={disabled}
        >
          <Ellipsis size={14} />
        </button>
      }
    >
      <MenuItem icon={Pencil} onSelect={edit}>
        Rename or change icon…
      </MenuItem>
      <MenuItem
        icon={ArrowUp}
        shortcut="Alt+ArrowUp"
        disabled={index === 0}
        onSelect={() => {
          move(-1);
        }}
      >
        Move up
      </MenuItem>
      <MenuItem
        icon={ArrowDown}
        shortcut="Alt+ArrowDown"
        disabled={index === count - 1}
        onSelect={() => {
          move(1);
        }}
      >
        Move down
      </MenuItem>
      <MenuSeparator />
      <MenuItem icon={Trash2} danger onSelect={remove}>
        Delete view…
      </MenuItem>
    </Menu>
  );
}

/**
 * The saved views of the team in view and the global ones. Each opens its
 * list; drag one, press Alt+↑ or Alt+↓ on it, or use its menu to reorder.
 * Its menu, also on right click, renames or deletes it.
 */
export function ViewsNav({
  bootstrap,
  teamKey,
  onNavigate,
}: {
  bootstrap: BootstrapData;
  teamKey: string;
  /** The phone's sheet closes once a view is chosen. */
  onNavigate?: (() => void) | undefined;
}) {
  const shown = visibleViews(bootstrap.views, teamKey);
  const active = useActiveView(teamKey);
  const [menu, setMenu] = useState<string>();
  const [editing, setEditing] = useState<SavedView>();
  const ViewDialog = viewDialog.current?.ViewDialog;
  const [deleting, setDeleting] = useState<SavedView>();
  const [dragging, setDragging] = useState<string>();
  const [over, setOver] = useState<string>();
  const me = useCurrentActor().key;
  const writable = bootstrap.writesEnabled;
  // Views being saved have no server ID to reorder by yet.
  const settled = shown.every((view) => !view.id.startsWith("optimistic-"));
  // Moving a link in the document takes focus from it, so a link reordered
  // from the keyboard is focused again once React has committed the new
  // order. Each render passes the links a new ref callback, which React
  // calls after it has moved them; the first commit whose order differs
  // from the one the reorder started from focuses the link (AI-1243: a
  // frame scheduled after the cache write could run before that commit).
  const order = shown.map(({ id }) => id).join(" ");
  const pendingFocus = useRef<{ id: string; from: string }>(undefined);
  const refocus = (element: HTMLAnchorElement | null) => {
    const pending = pendingFocus.current;
    if (
      element === null ||
      pending === undefined ||
      pending.from === order ||
      element.dataset["view"] !== pending.id
    ) {
      return;
    }
    pendingFocus.current = undefined;
    element.focus();
  };
  const reorder = (ids: string[] | undefined, focus?: string) => {
    if (ids === undefined || !settled) {
      return;
    }
    if (focus !== undefined) {
      pendingFocus.current = { id: focus, from: order };
    }
    void reorderViews(ids);
  };
  if (shown.length === 0) {
    return null;
  }
  return (
    <div className="ui-nav-group">
      <p className="ui-nav-label" id="views-heading">
        Views
      </p>
      <ul className="ui-nav-list view-nav" aria-labelledby="views-heading">
        {shown.map((view, index) => (
          <li
            key={view.id}
            className="view-nav-item"
            data-over={
              over === view.id && dragging !== view.id ? "" : undefined
            }
            onDragOver={(event) => {
              if (dragging !== undefined) {
                event.preventDefault();
                setOver(view.id);
              }
            }}
            onDrop={(event) => {
              event.preventDefault();
              const id = event.dataTransfer.getData(dragType);
              setDragging(undefined);
              setOver(undefined);
              reorder(reorderTo(bootstrap.views, id, view.id));
            }}
          >
            <Link
              to={viewUrl(view, { teamKey, me })}
              className="ui-nav-item"
              aria-current={active(view) ? "page" : undefined}
              data-view={view.id}
              ref={refocus}
              draggable={writable && settled}
              onClick={onNavigate}
              onDragStart={(event) => {
                event.dataTransfer.setData(dragType, view.id);
                event.dataTransfer.effectAllowed = "move";
                setDragging(view.id);
              }}
              onDragEnd={() => {
                setDragging(undefined);
                setOver(undefined);
              }}
              onContextMenu={(event) => {
                if (writable) {
                  event.preventDefault();
                  setMenu(view.id);
                }
              }}
              onKeyDown={(event) => {
                if (
                  writable &&
                  event.altKey &&
                  (event.key === "ArrowUp" || event.key === "ArrowDown")
                ) {
                  event.preventDefault();
                  reorder(
                    moveView(
                      bootstrap.views,
                      shown,
                      view.id,
                      event.key === "ArrowUp" ? -1 : 1,
                    ),
                    view.id,
                  );
                }
              }}
            >
              <ViewIcon name={view.icon} />
              <span className="ui-nav-text">{view.name}</span>
              {view.teamKey === null && (
                <span className="view-scope" title="Shown in every team">
                  <span className="sr-only">, all teams</span>
                </span>
              )}
            </Link>
            <ViewActions
              view={view}
              index={index}
              count={shown.length}
              disabled={!writable}
              open={menu === view.id}
              setOpen={(next) => {
                if (next) {
                  viewDialog.prefetch();
                }
                setMenu(next ? view.id : undefined);
              }}
              edit={() => {
                void withViewDialog(() => {
                  setEditing(view);
                });
              }}
              remove={() => {
                setDeleting(view);
              }}
              move={(delta) => {
                reorder(moveView(bootstrap.views, shown, view.id, delta));
              }}
            />
          </li>
        ))}
      </ul>
      {editing !== undefined && ViewDialog !== undefined && (
        <ViewDialog
          key={editing.id}
          open
          title="Edit view"
          submitLabel="Save"
          teamKey={teamKey}
          view={editing}
          onClose={() => {
            setEditing(undefined);
          }}
          onSubmit={(draft) => {
            setEditing(undefined);
            void updateView(editing.id, {
              ...draft,
              params: scopedParams(editing.params, draft.teamKey),
            });
          }}
        />
      )}
      <Dialog
        title={`Delete view “${deleting?.name ?? ""}”?`}
        open={deleting !== undefined}
        onOpenChange={(next) => {
          if (next) {
            return;
          }
          setDeleting(undefined);
        }}
        size="lg"
      >
        <p>The view is removed for everyone. Its issues are not changed.</p>
        <div className="actions">
          <button
            onClick={() => {
              setDeleting(undefined);
            }}
          >
            Cancel
          </button>
          <button
            className="danger"
            onClick={() => {
              if (deleting !== undefined) {
                void deleteView(deleting);
              }
              setDeleting(undefined);
            }}
          >
            Delete view
          </button>
        </div>
      </Dialog>
    </div>
  );
}
