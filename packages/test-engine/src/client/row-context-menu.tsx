import { useState, type ReactNode } from "react";
import {
  ContextMenu,
  MenuItem,
  MenuLinkItem,
  MenuSeparator,
  toast,
} from "@shepherdjerred/console-ui";
import { woodpeckerPipelineLink } from "@shepherdjerred/ops-model/tool-links.ts";
import { CopyIcon, ExternalLinkIcon, TerminalIcon } from "lucide-react";
import { runDetailHelpers } from "./repro-command.ts";

type ReproTestCase = Parameters<typeof runDetailHelpers.buildReproCommand>[0];

async function copyToClipboard(text: string, label: string): Promise<void> {
  if (typeof navigator === "undefined") {
    toast.error(`Clipboard unavailable for ${label}`);
    return;
  }
  try {
    await navigator.clipboard.writeText(text);
    toast.notify(`Copied ${label}`);
  } catch {
    toast.error(`Could not copy ${label}`);
  }
}

function rowKeyFromTarget(target: Element | null): string | null {
  return target instanceof HTMLElement ? (target.dataset["key"] ?? null) : null;
}

/**
 * Shared row ContextMenu for test-case tables (RunDetail executions, Flakes,
 * Slowest, Overview flaky preview). Binds to `tr[data-key]` rendered by
 * `DataTable`.
 */
export function TestCaseContextMenu<T extends ReproTestCase>({
  rows,
  getKey,
  pipelineNumber,
  children,
}: {
  readonly rows: readonly T[];
  readonly getKey: (row: T) => string;
  readonly pipelineNumber?: number | undefined;
  readonly children: ReactNode;
}): React.JSX.Element {
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const activeRow =
    activeKey === null
      ? undefined
      : rows.find((row) => getKey(row) === activeKey);
  const woodpecker =
    pipelineNumber === undefined
      ? undefined
      : woodpeckerPipelineLink(pipelineNumber);

  return (
    <ContextMenu
      label={
        activeRow === undefined
          ? "Test case actions"
          : `Actions for ${activeRow.caseName}`
      }
      targets="tr[data-key]"
      onOpenChange={(open, { target }) => {
        setActiveKey(open ? rowKeyFromTarget(target) : null);
      }}
      menu={
        activeRow === undefined ? null : (
          <>
            <MenuItem
              icon={TerminalIcon}
              onSelect={() => {
                void copyToClipboard(
                  runDetailHelpers.buildReproCommand(activeRow),
                  "repro command",
                );
              }}
            >
              Copy repro command
            </MenuItem>
            <MenuItem
              icon={CopyIcon}
              onSelect={() => {
                void copyToClipboard(activeRow.caseName, "test name");
              }}
            >
              Copy test name
            </MenuItem>
            {woodpecker === undefined ? null : (
              <>
                <MenuSeparator />
                <MenuLinkItem
                  icon={ExternalLinkIcon}
                  href={woodpecker.url}
                  render={<a target="_blank" rel="noopener noreferrer" />}
                >
                  Open {woodpecker.label}
                </MenuLinkItem>
              </>
            )}
          </>
        )
      }
    >
      {children}
    </ContextMenu>
  );
}

type RunContextRow = {
  readonly id: string;
  readonly pipelineNumber: number;
  readonly workflow: string;
  readonly commitSha: string;
};

/**
 * Shared row ContextMenu for test-run tables (Runs page and Overview recent
 * runs). Opens the Woodpecker pipeline or copies commit/pipeline identifiers.
 */
export function RunRowContextMenu({
  rows,
  children,
}: {
  readonly rows: readonly RunContextRow[];
  readonly children: ReactNode;
}): React.JSX.Element {
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const activeRow =
    activeKey === null ? undefined : rows.find((row) => row.id === activeKey);
  const woodpecker =
    activeRow === undefined
      ? undefined
      : woodpeckerPipelineLink(activeRow.pipelineNumber);

  return (
    <ContextMenu
      label={
        activeRow === undefined
          ? "Run actions"
          : `Actions for pipeline #${String(activeRow.pipelineNumber)}`
      }
      targets="tr[data-key]"
      onOpenChange={(open, { target }) => {
        setActiveKey(open ? rowKeyFromTarget(target) : null);
      }}
      menu={
        activeRow === undefined || woodpecker === undefined ? null : (
          <>
            <MenuLinkItem
              icon={ExternalLinkIcon}
              href={woodpecker.url}
              render={<a target="_blank" rel="noopener noreferrer" />}
            >
              Open {woodpecker.label}
            </MenuLinkItem>
            <MenuSeparator />
            <MenuItem
              icon={CopyIcon}
              onSelect={() => {
                void copyToClipboard(activeRow.commitSha, "commit SHA");
              }}
            >
              Copy commit SHA
            </MenuItem>
            <MenuItem
              icon={CopyIcon}
              onSelect={() => {
                void copyToClipboard(
                  `#${String(activeRow.pipelineNumber)}`,
                  "pipeline number",
                );
              }}
            >
              Copy pipeline #{String(activeRow.pipelineNumber)}
            </MenuItem>
          </>
        )
      }
    >
      {children}
    </ContextMenu>
  );
}
