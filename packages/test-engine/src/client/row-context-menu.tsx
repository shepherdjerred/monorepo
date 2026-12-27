import { useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import {
  ContextMenu,
  MenuItem,
  MenuLinkItem,
  MenuSeparator,
  isContextMenuKey,
  toast,
} from "@shepherdjerred/console-ui";
import { woodpeckerPipelineLink } from "@shepherdjerred/ops-model/tool-links.ts";
import { CopyIcon, ExternalLinkIcon, TerminalIcon } from "lucide-react";
import { runDetailHelpers } from "./repro-command.ts";

type ReproTestCase = Parameters<typeof runDetailHelpers.buildReproCommand>[0];

const CURRENT_ROW_SELECTOR = "tr[data-current][data-key]";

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

function findCurrentRow(container: Element | null): HTMLElement | null {
  const row = container?.querySelector(CURRENT_ROW_SELECTOR) ?? null;
  return row instanceof HTMLElement ? row : null;
}

type DatasetNode = {
  readonly dataset: Readonly<Record<string, string | undefined>>;
};

type RowContainer = {
  readonly querySelector: (selector: string) => Element | DatasetNode | null;
};

function readRowKey(node: Element | DatasetNode | null): string | null {
  if (node === null) return null;
  if (typeof HTMLElement !== "undefined" && node instanceof HTMLElement) {
    return node.dataset["key"] ?? null;
  }
  if ("dataset" in node) {
    return node.dataset["key"] ?? null;
  }
  return null;
}

/**
 * Resolves the row key for a context menu open event. Prefers the clicked or
 * focused row `target`, falling back to the table's keyboard-navigated current
 * row (`tr[data-current][data-key]`).
 */
export function resolveContextMenuRowKey(
  target: Element | DatasetNode | null,
  container: RowContainer | null,
): string | null {
  const targetKey = readRowKey(target);
  if (targetKey !== null) {
    return targetKey;
  }
  return readRowKey(container?.querySelector(CURRENT_ROW_SELECTOR) ?? null);
}

/**
 * Retargets Shift+F10 / ContextMenu key presses to the table's active `j`/`k`
 * row (`tr[data-current][data-key]`), because `DataTable` keyboard navigation
 * updates `data-current` without moving DOM focus.
 */
function handleKeyboardContextMenu(
  event: KeyboardEvent<HTMLElement>,
  container: Element | null,
): void {
  if (!isContextMenuKey(event)) return;
  const currentRow = findCurrentRow(container);
  if (currentRow === null) return;
  event.preventDefault();
  event.stopPropagation();
  const rect = currentRow.getBoundingClientRect();
  currentRow.dispatchEvent(
    new MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
      clientX: rect.left + Math.min(16, rect.width / 2),
      clientY: rect.top + Math.min(rect.height, 28),
    }),
  );
}

function RowContextMenuHost({
  label,
  menu,
  onActiveKeyChange,
  children,
}: {
  readonly label: string;
  readonly menu: ReactNode;
  readonly onActiveKeyChange: (key: string | null) => void;
  readonly children: ReactNode;
}): React.JSX.Element {
  const containerRef = useRef<HTMLDivElement>(null);
  return (
    <div
      ref={containerRef}
      onKeyDownCapture={(event) => {
        handleKeyboardContextMenu(event, containerRef.current);
      }}
    >
      <ContextMenu
        label={label}
        targets="tr[data-key]"
        onOpenChange={(open, { target }) => {
          onActiveKeyChange(
            open
              ? resolveContextMenuRowKey(target, containerRef.current)
              : null,
          );
        }}
        menu={menu}
      >
        {children}
      </ContextMenu>
    </div>
  );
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
  const reproCommand =
    activeRow === undefined
      ? null
      : runDetailHelpers.buildReproCommand(activeRow);
  const woodpecker =
    pipelineNumber === undefined
      ? undefined
      : woodpeckerPipelineLink(pipelineNumber);

  return (
    <RowContextMenuHost
      label={
        activeRow === undefined
          ? "Test case actions"
          : `Actions for ${activeRow.caseName}`
      }
      onActiveKeyChange={setActiveKey}
      menu={
        activeRow === undefined ? null : (
          <>
            {reproCommand === null ? null : (
              <MenuItem
                icon={TerminalIcon}
                onSelect={() => {
                  void copyToClipboard(reproCommand, "repro command");
                }}
              >
                Copy repro command
              </MenuItem>
            )}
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
    </RowContextMenuHost>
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
    <RowContextMenuHost
      label={
        activeRow === undefined
          ? "Run actions"
          : `Actions for pipeline #${String(activeRow.pipelineNumber)}`
      }
      onActiveKeyChange={setActiveKey}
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
    </RowContextMenuHost>
  );
}
