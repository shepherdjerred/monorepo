import { useState, type ReactNode } from "react";
import {
  Archive,
  Copy,
  ExternalLink,
  GitBranch,
  GitFork,
  Link2,
  ListPlus,
  SquareCheck,
  Trash2,
  Unlink,
  UserRoundCheck,
} from "lucide-react";
import {
  ContextMenu,
  MenuItem,
  MenuSeparator,
} from "@shepherdjerred/console-ui";
import { duePanel } from "#client/due/due-picker.tsx";
import {
  removeParent,
  requestParent,
  requestSubIssue,
} from "#client/hierarchy/hierarchy-actions.ts";
import type { BootstrapData, Issue } from "#client/data/api.ts";
import {
  assignToMe,
  confirmDelete,
  copyBranchNames,
  copyIds,
  copyLinks,
  openInNewTab,
  toggleArchived,
} from "./issue-actions.ts";
import { selectionStore, toggleSelected, useSelection } from "./selection.ts";
import { keysOf, PropertyMenus } from "./menu-items.tsx";
import { feedback } from "#client/feedback/index.ts";

/** Where the issues sit in a hierarchy: their parent, a new sub-issue. */
function HierarchyItems({
  issues,
  targets,
}: {
  issues: readonly Issue[];
  targets: readonly string[];
}) {
  const [only, ...rest] = issues;
  return (
    <>
      <MenuItem
        icon={GitFork}
        onSelect={() => {
          requestParent(targets);
        }}
      >
        Set parent…
      </MenuItem>
      {only !== undefined && rest.length === 0 && (
        <MenuItem
          icon={ListPlus}
          {...keysOf("O")}
          onSelect={() => {
            requestSubIssue(only.identifier);
          }}
        >
          Add sub-issue
        </MenuItem>
      )}
      {issues.some((issue) => issue.parent !== null) && (
        <MenuItem
          icon={Unlink}
          onSelect={() => {
            removeParent(targets);
          }}
        >
          Remove parent
        </MenuItem>
      )}
    </>
  );
}

/** Copying and opening: open to everyone, even while writes are off. */
function CopyItems({
  issues,
  targets,
}: {
  issues: readonly Issue[];
  targets: readonly string[];
}) {
  const [only] = issues;
  const one = issues.length === 1;
  return (
    <>
      <MenuItem
        icon={Copy}
        {...keysOf("copyId")}
        onSelect={() => {
          copyIds(targets);
        }}
      >
        {one ? "Copy ID" : "Copy IDs"}
      </MenuItem>
      <MenuItem
        icon={Link2}
        {...keysOf("copyLink")}
        onSelect={() => {
          copyLinks(targets);
        }}
      >
        {one ? "Copy link" : "Copy links"}
      </MenuItem>
      <MenuItem
        icon={GitBranch}
        onSelect={() => {
          copyBranchNames(targets);
        }}
      >
        {one ? "Copy branch name" : "Copy branch names"}
      </MenuItem>
      {only !== undefined && one && (
        <MenuItem
          icon={ExternalLink}
          onSelect={() => {
            openInNewTab(only.identifier);
          }}
        >
          Open in new tab
        </MenuItem>
      )}
    </>
  );
}

/** The actions for the issues the menu opened on. */
function MenuItems({
  issues,
  targets,
  bootstrap,
  scope,
}: {
  issues: readonly Issue[];
  targets: readonly string[];
  bootstrap: BootstrapData;
  scope: string;
}) {
  const selection = useSelection(scope);
  const [only] = issues;
  const disabled = !bootstrap.writesEnabled;
  const anchor = () =>
    document.querySelector<HTMLElement>(
      `a[data-issue-row="${CSS.escape(targets[0] ?? "")}"]`,
    );
  const selected = only !== undefined && selection.ids.has(only.identifier);
  return (
    <>
      <div className="ui-menu-label" aria-hidden="true">
        {issues.length === 1
          ? `${only?.identifier ?? ""} · ${only?.title ?? ""}`
          : `${String(issues.length)} issues`}
      </div>
      {!disabled && (
        <PropertyMenus issues={issues} bootstrap={bootstrap} anchor={anchor} />
      )}
      {!disabled && (
        <>
          <MenuItem
            icon={UserRoundCheck}
            {...keysOf("i")}
            onSelect={() => {
              assignToMe(targets);
            }}
          >
            Assign to me
          </MenuItem>
          <HierarchyItems issues={issues} targets={targets} />
        </>
      )}
      {only !== undefined && issues.length === 1 && (
        <MenuItem
          icon={SquareCheck}
          {...keysOf("x")}
          onSelect={() => {
            feedback("select");
            selectionStore.update(scope, (value) =>
              toggleSelected(value, only.identifier),
            );
          }}
        >
          {selected ? "Deselect" : "Select"}
        </MenuItem>
      )}
      <MenuSeparator />
      <CopyItems issues={issues} targets={targets} />
      {!disabled && (
        <>
          <MenuSeparator />
          <MenuItem
            icon={Archive}
            onSelect={() => {
              toggleArchived(targets);
            }}
          >
            {issues.length > 0 &&
            issues.every((issue) => issue.archivedAt !== null)
              ? "Unarchive"
              : "Archive"}
          </MenuItem>
          <MenuItem
            icon={Trash2}
            danger
            onSelect={() => {
              confirmDelete(targets);
            }}
          >
            Delete…
          </MenuItem>
        </>
      )}
    </>
  );
}

/**
 * Right click, or a long press on touch, on a row or card opens the issue's
 * actions: on the whole selection when that row is part of it. One
 * console-ui context menu serves the whole list.
 */
export function IssueContextMenu({
  bootstrap,
  items,
  scope,
  className,
  children,
}: {
  bootstrap: BootstrapData;
  items: readonly Issue[];
  scope: string;
  className: string;
  children: ReactNode;
}) {
  const [targets, setTargets] = useState<readonly string[]>([]);
  const [open, setOpen] = useState(false);
  const selection = useSelection(scope);
  const issues = items.filter(({ identifier }) => targets.includes(identifier));
  const [only] = issues;
  return (
    <ContextMenu
      className={className}
      targets="[data-row-issue]"
      exclude=".drag-handle"
      open={open}
      label={
        issues.length === 1
          ? `Actions for ${only?.identifier ?? ""}`
          : `Actions for ${String(issues.length)} issues`
      }
      onOpenChange={(next, { target, touch }) => {
        if (!next) {
          setOpen(false);
          return;
        }
        // The menu offers "Pick a date…"; its picker loads meanwhile.
        duePanel.prefetch();
        const row =
          target instanceof HTMLElement
            ? target.dataset["rowIssue"]
            : undefined;
        if (row === undefined) {
          return;
        }
        if (touch) {
          feedback("longPress");
        }
        setTargets(
          selection.ids.has(row)
            ? items
                .map(({ identifier }) => identifier)
                .filter((identifier) => selection.ids.has(identifier))
            : [row],
        );
        setOpen(true);
      }}
      menu={
        <MenuItems
          issues={issues}
          targets={targets}
          bootstrap={bootstrap}
          scope={scope}
        />
      }
    >
      {children}
    </ContextMenu>
  );
}
