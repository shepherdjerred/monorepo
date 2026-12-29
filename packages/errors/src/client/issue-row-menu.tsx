import {
  ContextMenu,
  MenuItem,
  MenuSeparator,
  toast,
} from "@shepherdjerred/console-ui";
import {
  ArrowUpRightIcon,
  BellIcon,
  BellOffIcon,
  CheckCircle2Icon,
  CopyIcon,
  RotateCcwIcon,
  TerminalIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";
import type { IssueListItem, IssueState } from "#shared/contract.ts";
import { issueTriage } from "./format.ts";

async function copyText(text: string, label: string): Promise<void> {
  if (typeof navigator === "undefined") return;
  try {
    await navigator.clipboard.writeText(text);
    toast.notify(label);
  } catch {
    toast.error("Unable to copy to clipboard");
  }
}

function IssueRowMenuItems({
  issue,
  triageTargets,
  isMutating,
  onOpen,
  onTriage,
}: {
  readonly issue: IssueListItem | undefined;
  readonly triageTargets: readonly IssueListItem[];
  readonly isMutating: boolean;
  readonly onOpen: (issue: IssueListItem) => void;
  readonly onTriage: (
    targets: readonly IssueListItem[],
    state: IssueState,
  ) => void;
}): React.JSX.Element | null {
  if (issue === undefined) return null;
  const ref = issueTriage.ref(issue);
  const resolveState = issueTriage.nextResolveState(triageTargets);
  const muteState = issueTriage.nextMuteState(triageTargets);
  const suffix =
    triageTargets.length > 1 ? ` (${String(triageTargets.length)})` : "";

  return (
    <>
      <div className="ui-menu-label" aria-hidden="true">
        {`${ref} · ${issue.type}`}
      </div>
      <MenuItem
        icon={ArrowUpRightIcon}
        shortcut="Enter"
        onSelect={() => {
          onOpen(issue);
        }}
      >
        Open issue
      </MenuItem>
      <MenuItem
        icon={CopyIcon}
        onSelect={() => {
          void copyText(ref, `Copied ${ref}`);
        }}
      >
        {issue.identifier === undefined
          ? "Copy ID"
          : `Copy ${issue.identifier}`}
      </MenuItem>
      <MenuItem
        icon={TerminalIcon}
        onSelect={() => {
          void copyText(issueTriage.cliCommand(issue), "Copied CLI command");
        }}
      >
        Copy CLI command
      </MenuItem>
      <MenuSeparator />
      <MenuItem
        icon={resolveState === "OPEN" ? RotateCcwIcon : CheckCircle2Icon}
        shortcut="e"
        disabled={isMutating}
        onSelect={() => {
          onTriage(triageTargets, resolveState);
        }}
      >
        {`${resolveState === "OPEN" ? "Reopen" : "Resolve"}${suffix}`}
      </MenuItem>
      <MenuItem
        icon={muteState === "OPEN" ? BellIcon : BellOffIcon}
        shortcut="m"
        disabled={isMutating}
        onSelect={() => {
          onTriage(triageTargets, muteState);
        }}
      >
        {`${muteState === "OPEN" ? "Unmute" : "Mute"}${suffix}`}
      </MenuItem>
    </>
  );
}

export function IssueRowMenu({
  items,
  byId,
  selectedIds,
  isMutating,
  onFocusRow,
  onOpen,
  onTriage,
  children,
}: {
  readonly items: readonly IssueListItem[];
  readonly byId: ReadonlyMap<string, IssueListItem>;
  readonly selectedIds: ReadonlySet<string>;
  readonly isMutating: boolean;
  readonly onFocusRow: (key: string) => void;
  readonly onOpen: (issue: IssueListItem) => void;
  readonly onTriage: (
    targets: readonly IssueListItem[],
    state: IssueState,
  ) => void;
  readonly children: ReactNode;
}): React.JSX.Element {
  const [contextIssueId, setContextIssueId] = useState<string | null>(null);
  const [open, setOpen] = useState(false);

  const issue = contextIssueId === null ? undefined : byId.get(contextIssueId);
  const triageTargets =
    issue === undefined
      ? []
      : selectedIds.has(issue.id) && selectedIds.size > 1
        ? items.filter((item) => selectedIds.has(item.id))
        : [issue];

  return (
    <ContextMenu
      targets="tr[data-key]"
      open={open}
      label={
        issue === undefined
          ? "Issue actions"
          : `Actions for ${issueTriage.ref(issue)}`
      }
      onOpenChange={(next, { target }) => {
        if (!next) {
          setOpen(false);
          return;
        }
        const key =
          target instanceof HTMLElement ? target.dataset["key"] : undefined;
        if (key === undefined || !byId.has(key)) return;
        onFocusRow(key);
        setContextIssueId(key);
        setOpen(true);
      }}
      menu={
        <IssueRowMenuItems
          issue={issue}
          triageTargets={triageTargets}
          isMutating={isMutating}
          onOpen={onOpen}
          onTriage={onTriage}
        />
      }
    >
      {children}
    </ContextMenu>
  );
}
